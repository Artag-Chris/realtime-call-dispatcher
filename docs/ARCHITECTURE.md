# Arquitectura Técnica — Ecomfy Real-Time Call Dispatcher

Este documento detalla las decisiones de arquitectura, el ciclo de vida formal de las llamadas (FSM), el control de concurrencia ACID, la estrategia de desacoplamiento de proveedores telefónicos, la instrumentación de latencia (`t0..t5`), los resultados reales del benchmark de 500 llamadas concurrentes y la hoja de ruta a producción.

---

## 1. Vista General y Arquitectura Hexagonal (Puertos y Adaptadores)

El backend está estructurado como un **monolito modular en NestJS (TypeScript)** siguiendo **Arquitectura Hexagonal**: el núcleo de dominio (`src/domain`) no tiene ninguna dependencia de frameworks, SQL, Redis, WebSockets ni proveedores telefónicos.

```mermaid
flowchart TB
  subgraph External["Entradas Externas / Adaptadores Primarios"]
    Sim["Simulador HTTP / UI"]
    Twilio["Twilio Voice Webhook (HMAC-SHA1)"]
    AgentsUI["Consola de Agentes & Dashboard (Next.js + Socket.IO)"]
  end

  subgraph Presentation["Capa de Presentación (NestJS)"]
    WH["WebhooksController"]
    REST["CallsController / AgentsController / MetricsController"]
    WS["DispatcherGateway (Socket.IO)"]
  end

  subgraph Application["Capa de Aplicación (Casos de Uso)"]
    CDS["CallDispatcherService"]
    AMS["AgentManagementService"]
    MS["MetricsService"]
  end

  subgraph Domain["Núcleo de Dominio Puro (Zero Framework Deps)"]
    FSM["CallStateMachine (FSM)"]
    STRAT["SimultaneousRingStrategy"]
    PORTS["Ports: TelephonyPort, CallRepo, AgentRepo, QueuePort, RealtimePort"]
  end

  subgraph Infra["Adaptadores Secundarios (Infraestructura)"]
    PG[("PostgreSQL 16 (Pool max=25)")]
    REDIS[("Redis 7 + BullMQ (concurrency=25)")]
    SIM_AD["SimulatorTelephonyAdapter"]
    TW_AD["TwilioTelephonyAdapter"]
  end

  Sim --> WH
  Twilio --> WH
  AgentsUI <--> REST
  AgentsUI <--> WS
  WH --> CDS
  REST --> CDS
  REST --> AMS
  REST --> MS
  WS <--> CDS
  CDS --> FSM
  CDS --> STRAT
  CDS --> PORTS
  PORTS -.-> PG
  PORTS -.-> REDIS
  PORTS -.-> SIM_AD
  PORTS -.-> TW_AD
```

---

## 2. Ciclo de Vida de la Llamada (Máquina de Estados Finita — FSM)

El enunciado delega intencionalmente la definición del ciclo de vida completo. Implementamos y validamos formalmente la siguiente FSM en [`call-state-machine.ts`](../apps/api/src/domain/fsm/call-state-machine.ts):

```mermaid
stateDiagram-v2
  [*] --> RECEIVED : Webhook entrante (t1)
  RECEIVED --> DISTRIBUTING : >=1 agente AVAILABLE (t2, t3)
  RECEIVED --> QUEUED : 0 agentes elegibles
  RECEIVED --> HUNG_UP : Prospecto cuelga antes de enrutar

  QUEUED --> DISTRIBUTING : Agente pasa a AVAILABLE antes de 20s
  QUEUED --> UNASSIGNED : Expira Queue Timeout (20s)
  QUEUED --> HUNG_UP : Prospecto cuelga en cola

  DISTRIBUTING --> ASSIGNED : Primer agente gana Claim SQL atómico (t4, t5)
  DISTRIBUTING --> QUEUED : Todos los agentes notificados se desconectan
  DISTRIBUTING --> NO_ANSWER : Expira Ring Timeout (25s) o todos rechazan
  DISTRIBUTING --> HUNG_UP : Prospecto cuelga mientras timbra

  ASSIGNED --> IN_PROGRESS : Puenteo de voz confirmado (bridge)
  ASSIGNED --> DISTRIBUTING : Agente ganador se desconecta antes de puenteo
  ASSIGNED --> QUEUED : Agente ganador se desconecta y no hay otros disponibles
  ASSIGNED --> COMPLETED : Llamada finalizada
  ASSIGNED --> HUNG_UP : Prospecto cuelga tras asignación

  IN_PROGRESS --> COMPLETED : Llamada finalizada (libera agente -> AVAILABLE)
  IN_PROGRESS --> HUNG_UP : Llamada cortada (libera agente -> AVAILABLE)

  COMPLETED --> [*]
  NO_ANSWER --> [*]
  HUNG_UP --> [*]
  UNASSIGNED --> [*]
```

### Reglas Operativas Definidas
1. **Tiempo máximo de timbre (`RING_TIMEOUT_MS = 25000`):** Si ningún agente acepta en 25s, un job diferido de BullMQ marca la llamada como `NO_ANSWER` y emite `call:cancelled` (`reason: 'RING_TIMEOUT'`) a todos los agentes notificados.
2. **Estado del agente ganador y liberación:** Dentro de la misma transacción SQL en que la llamada pasa a `ASSIGNED`, el agente ganador pasa de `AVAILABLE` a `BUSY` y se incrementa `accepted_calls`. Al finalizar la llamada (`COMPLETED` o `HUNG_UP`), el agente vuelve automáticamente a `AVAILABLE` y el sistema revisa inmediatamente si existe alguna llamada `QUEUED` compatible para despacharla sin demora.
3. **Finalización de llamada:** Mediante `POST /api/calls/:id/bridge` (`ASSIGNED -> IN_PROGRESS`) y `POST /api/calls/:id/complete` (`IN_PROGRESS/ASSIGNED -> COMPLETED`).
4. **Prospecto cuelga mientras timbra:** `POST /api/calls/:id/hangup` transiciona a `HUNG_UP`, cancela los timers pendientes en BullMQ y emite `call:cancelled` (`reason: 'CALLER_HUNG_UP'`) a todos los agentes en timbrado.

---

## 3. Resolución de los 6 Escenarios Críticos Obligatorios

### Escenario 1: Dos o más agentes aceptan simultáneamente (Consistencia ACID)
La garantía reside **100% en PostgreSQL**, nunca en el frontend ni en memoria del proceso Node.js. `PostgresCallRepository.atomicClaimCall` ejecuta una transacción atómica:

```sql
BEGIN;

UPDATE calls
SET status = 'ASSIGNED',
    assigned_agent_id = $2,
    t4_accept_received_ms = $3,
    t5_assigned_ms = (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT,
    version = version + 1,
    updated_at = NOW()
WHERE id = $1
  AND status = 'DISTRIBUTING'
RETURNING *;
-- Si rowCount = 0 -> ROLLBACK y HTTP 409 Conflict

UPDATE agents
SET status = 'BUSY',
    accepted_calls = accepted_calls + 1,
    updated_at = NOW()
WHERE id = $2
  AND status = 'AVAILABLE'
RETURNING *;
-- Si rowCount = 0 -> ROLLBACK y HTTP 409 Conflict

INSERT INTO call_events (...) VALUES (...);

COMMIT;
```

- PostgreSQL adquiere un bloqueo exclusivo a nivel de fila (`FOR UPDATE` implícito del `UPDATE`) sobre la llamada.
- Solo la primera transacción observa `status = 'DISTRIBUTING'` y actualiza 1 fila. Todas las concurrentes esperan a que libere el lock, reevalúan `WHERE status = 'DISTRIBUTING'` (ahora falso), retornan `0` filas y reciben **`409 Conflict`**.
- Inmediatamente tras el `COMMIT`, el backend cancela los timers BullMQ y emite `call:cancelled` por WebSocket a los agentes perdedores.

### Escenario 2: Alta concurrencia — Benchmark real de 500 llamadas concurrentes
PostgreSQL en Docker arranca con `max_connections = 100`. Para evitar saturar el pool:
- **Ingesta asíncrona (`HTTP 202 Accepted`):** el webhook valida/deduplica, encola en BullMQ y responde de inmediato.
- **Workers acotados:** `BULLMQ_CONCURRENCY=25` emparejado con `DB_POOL_MAX=25`.
- **Optimizaciones descubiertas al perfilar la ráfaga real:**
  1. *Coalescing* de métricas (`broadcastMetrics` agrupado cada 250ms) para evitar cientos de agregaciones `PERCENTILE_CONT` simultáneas.
  2. Bloqueo ordenado determinista (`ORDER BY id ASC FOR UPDATE`) al actualizar `received_calls` en múltiples agentes, eliminando deadlocks `40P01` bajo 25 workers paralelos.

**Resultados reales obtenidos localmente (`npm run test:load-500`):**
- **Ingesta HTTP:** `500/500` llamadas aceptadas (`HTTP 202`) en **956 ms** (**523 req/s**)
- **Distribución completa (500 workers BullMQ):** **3,369 ms** totales (`ASSIGNED=20, DISTRIBUTING=480`, **0** llamadas atascadas en `RECEIVED`)
- **Carrera concurrente simultánea (20 llamadas × 3 agentes):** **20** ganadores únicos, **0** asignaciones duplicadas
- **Latencia de distribución (`t3 - t1`):** `p50 = 1795 ms`, `p95 = 2540 ms`, `p99 = 2689 ms`, `max = 2777 ms`
- **Integridad PostgreSQL:** `duplicate_assignments = 0`

### Escenario 3: Desconexión de un agente
- **Antes de aceptar:** Al detectar cierre de Socket.IO (o expiración de heartbeat), el agente pasa a `OFFLINE` y se remueve de `notified_agent_ids`. La llamada **continúa timbrando** al resto de agentes elegibles; si era el último agente notificado, transiciona a `QUEUED` (20s).
- **Justo después de aceptar (antes de puenteo `IN_PROGRESS`):** Si el agente pierde conexión mientras la llamada sigue en `ASSIGNED` con `bridged_at_ms IS NULL`, el sistema revierte automáticamente la llamada a `DISTRIBUTING` (re-timbrando a los demás agentes disponibles y excluyendo al agente caído) o a `QUEUED` si no quedan agentes libres.

### Escenario 4: Medición y optimización de latencia (`t0..t5`)
Todos los timestamps se persisten en milisegundos usando el **reloj del servidor como fuente única de verdad** (evitando *clock skew* entre navegadores de agentes):
- `t0_provider_ms`: Timestamp reportado por el proveedor telefónico (o simulado).
- `t1_received_ms`: Recepción en el endpoint de ingesta del backend.
- `t2_distributing_ms`: Inicio de matching en worker BullMQ.
- `t3_broadcast_ms`: Emisión de `call:incoming` vía Socket.IO.
- `t4_accept_received_ms`: Recepción del clic de aceptación en el backend.
- `t5_assigned_ms`: Commit atómico en PostgreSQL (`clock_timestamp()`).

### Escenario 5: Webhooks duplicados (Idempotencia multicapa)
1. **Base de datos:** `UNIQUE (provider, external_call_id)` en `calls` + `UNIQUE (provider, external_call_id, event_type)` en `webhook_events` usando `INSERT ... ON CONFLICT DO NOTHING`.
2. **Cola:** `jobId` determinista (`distribute__${callId}`) en BullMQ.
3. Los duplicados retornan `200 OK` con `{ deduplicated: true, call }` sin crear llamadas ni trabajos repetidos.

### Escenario 6: Ningún agente disponible
- Si 0 agentes elegibles están `AVAILABLE`, la llamada pasa a `QUEUED` y agenda un job diferido `queue-timeout` (`QUEUE_TIMEOUT_MS = 20000`).
- Si cualquier agente elegible se libera (`COMPLETED` / `PATCH status=AVAILABLE`) antes de expirar el timer, se cancela el timeout y la llamada más antigua en `QUEUED` se promueve inmediatamente a `DISTRIBUTING`.
- Si expira el umbral sin agentes, pasa a estado terminal `UNASSIGNED`.

---

## 4. Desacoplamiento e Integración Futura con Twilio / Telnyx

El dominio depende exclusivamente de la interfaz `TelephonyPort`:
- `verifyWebhookSignature(headers, payload, url): boolean`
- `parseIncomingWebhook(payload): NormalizedIncomingCall`
- `bridgeCallToAgent(callId, externalCallId, agentId): Promise<void>`
- `cancelPendingRinging(callId, externalCallId, agentIds): Promise<void>`

Incluimos ya una implementación de referencia funcional ([`twilio-telephony.adapter.ts`](../apps/api/src/infrastructure/telephony/twilio-telephony.adapter.ts)) con validación criptográfica real de **`X-Twilio-Signature` (HMAC-SHA1 con `crypto.timingSafeEqual`)** y parseo de webhooks Voice (`CallSid`, `From`, `Campaign`, `Vertical`), probada en la suite de integración. Para incorporar **Telnyx** o **SignalWire**, basta crear un nuevo adaptador implementando `TelephonyPort` (validación Ed25519 en Telnyx + llamadas REST para *Call Control*) sin modificar una sola línea del dominio ni del motor de concurrencia.

---

## 5. Escalabilidad Horizontal y Paso a Producción

Para llevar este MVP a producción con miles de llamadas simultáneas:
1. **Socket.IO Redis Adapter (`@socket.io/redis-adapter`):** Permite escalar múltiples réplicas del API detrás de un Load Balancer (ALB/Cloudflare) manteniendo broadcasts coherentes entre instancias.
2. **PgBouncer en modo Transaction Pooling:** Permite escalar decenas de réplicas de API y workers sin agotar `max_connections` de PostgreSQL.
3. **Separación de procesos API vs. Workers:** Desplegar el consumidor BullMQ como servicio independiente autoescalable según profundidad de cola.
4. **Observabilidad:** Exportar métricas Prometheus/OpenTelemetry (`call_distribution_latency_ms`, `claim_conflict_total`, `bullmq_queue_depth`) y trazas distribuidas con `call_id` como `correlationId`.
5. **Autenticación y Seguridad:** JWT + RBAC para agentes/supervisores, rate limiting por IP/API Key, validación estricta de firmas de proveedor y cifrado TLS/WSS.
