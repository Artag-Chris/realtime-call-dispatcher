# Real-Time Call Dispatcher (`realtime-call-dispatcher`)

Plataforma fullstack para distribución de llamadas en tiempo real y estrategia de contactabilidad de leads en EE. UU., compuesta por:
1. **Estrategia de Contactabilidad de Leads en EE. UU. (+30%):** Diagnóstico por esferas de control, hipótesis, proveedores con costos en orden de magnitud, arquitectura de producto (*Connect Shield*), métricas con fórmulas, cumplimiento TCPA/DNC y plan de acción de 1 página para el **+30%**: [`docs/RETO_1_ESTRATEGIA_CONTACTABILIDAD.md`](./docs/RETO_1_ESTRATEGIA_CONTACTABILIDAD.md).
2. **Motor de Distribución de Llamadas en Tiempo Real (MVP Funcional):** Backend en **NestJS (Arquitectura Hexagonal)**, **PostgreSQL 16**, **Redis 7 + BullMQ**, **Socket.IO** y dashboard operativo en vivo en **Next.js 15 + Tailwind CSS**, con suite automatizada determinista, botón de ráfaga en vivo y benchmark de **500 llamadas concurrentes**.

---

## Stack Tecnológico y Justificación

| Capa | Tecnología | Justificación |
| :--- | :--- | :--- |
| **Backend** | **Node.js + NestJS (TypeScript)** | Monolito modular con inyección de dependencias nativa ideal para **Arquitectura Hexagonal (Ports & Adapters)**, soporte de primera clase para WebSockets y tipado estricto compartido. |
| **Persistencia & Concurrencia** | **PostgreSQL 16 (`pg` Pool max=25)** | Consistencia ACID real para la asignación única (`UPDATE ... WHERE status = 'DISTRIBUTING'`), restricciones `UNIQUE` para idempotencia de webhooks y cálculo nativo de percentiles (`PERCENTILE_CONT`). |
| **Cola & Timers** | **Redis 7 + BullMQ (`concurrency=25`)** | Desacopla la ingesta HTTP (`202 Accepted`) de la distribución bajo picos de tráfico, soporta `jobId` determinista y timers duraderos (`25s` ring timeout, `20s` queue timeout). |
| **Tiempo Real** | **Socket.IO** | Broadcast instantáneo de `call:incoming`, cancelación inmediata a agentes perdedores (`call:cancelled`), detección de desconexiones y actualización en vivo del panel operativo. |
| **Frontend** | **Next.js 15 (App Router) + Tailwind CSS** | Dashboard de monitoreo en tiempo real, consola interactiva de agentes y simulador con botones de 1 clic para pruebas de condición de carrera y deduplicación. |
| **Testing** | **Vitest + `tsx` Load Runner** | Pruebas unitarias de FSM, pruebas de integración E2E contra Postgres/Redis reales y script reproducible de 500 llamadas concurrentes. |

---

## Estructura del Repositorio

```text
realtime-call-dispatcher/
├── docker-compose.yml                  # PostgreSQL 16 + Redis 7 con healthchecks
├── .env.example                        # Variables de entorno documentadas
├── docs/
│   ├── RETO_1_ESTRATEGIA_CONTACTABILIDAD.md  # Entregable completo Reto 1 + Pregunta final (+30%)
│   ├── ARCHITECTURE.md                       # Diagramas Mermaid, FSM, ACID, Twilio y decisiones técnicas
│   └── ENTERPRISE_SCALING_AWS.md             # Hoja de ruta Enterprise: Microservicios, SQS FIFO/Kafka y AWS Multi-AZ
├── apps/
│   ├── api/                            # Backend NestJS Hexagonal
│   │   ├── sql/001_init.sql            # Esquema idempotente con constraints UNIQUE
│   │   ├── src/
│   │   │   ├── domain/                 # Entidades puras, FSM, SimultaneousRingStrategy, Ports
│   │   │   ├── application/            # CallDispatcherService, AgentManagementService, MetricsService
│   │   │   ├── infrastructure/         # Postgres repos, BullMQ queue, Socket.IO gateway, Simulator & Twilio adapters
│   │   │   └── presentation/           # REST controllers (/health, /api/agents, /api/calls, /api/webhooks, /api/metrics)
│   │   └── test/
│   │       ├── unit/                   # Pruebas unitarias del dominio y FSM
│   │       ├── integration/            # Suite E2E: carrera 10 agentes, duplicados, desconexiones, cola, Twilio HMAC
│   │       └── load/load-500.ts        # Benchmark reproducible de 500 llamadas concurrentes
│   └── web/                            # Dashboard & Consola de Agentes Next.js
└── package.json                        # Scripts de workspace raíz
```

---

## Instalación y Ejecución Local (Paso a Paso)

### Prerrequisitos
- **Node.js** `>= 20` (probado en `v24.18.1`)
- **Docker** y **Docker Compose**

### 1. Clonar y configurar variables de entorno
```bash
git clone https://github.com/Artag-Chris/realtime-call-dispatcher.git
cd realtime-call-dispatcher
cp .env.example .env
```

### 2. Levantar TODO en Docker con un solo comando (Recomendado — misma red Docker `call-dispatcher-net`)
Levanta **PostgreSQL 16 + Redis 7 + Migraciones + Seed + Backend API + Frontend Next.js** en contenedores conectados en la misma red sin tener que entrar a ninguna subcarpeta:
```bash
docker compose up --build -d
# (o con npm: npm run docker:up)
```
> Para recrear todo desde cero limpiando volúmenes: `npm run docker:recreate`  
> Para detener todo: `npm run docker:down`

Una vez iniciado:
- **Dashboard & Consola de Agentes (Next.js):** `http://localhost:3000`
- **API REST & WebSocket (NestJS):** `http://localhost:3001` (Healthcheck: `http://localhost:3001/health`)

*(Opcional — modo desarrollo local con hot-reload fuera de Docker: `npm install && npm run dev`.)*

---

## Pruebas Automatizadas y Benchmark de 500 Llamadas

Todas las pruebas son deterministas y se ejecutan con un solo comando (requieren `npm run infra:up` activo):

```bash
# 1. Suite completa: unit tests (FSM + Strategy) + integración (6 escenarios obligatorios + Twilio HMAC)
npm test

# 2. Benchmark de estrés: 500 llamadas concurrentes + carrera simultánea + auditoría SQL
npm run test:load-500
```

### Resultados Verificados

**Suite automatizada (`npm test`):** `15/15` pruebas aprobadas en ~6.4s (aislada mediante cola BullMQ dedicada `BULLMQ_QUEUE_NAME`):
- `GET /health` valida PostgreSQL y Redis.
- **Escenario 1 (Carrera 10 agentes):** 10 `POST /api/calls/:id/accept` en `Promise.all` → exactamente **1 ganador (`201`)**, **9 rechazados (`409 Conflict`)**, perdedores notificados vía WebSocket (`call:cancelled`).
- **Escenario 3 (Desconexión de agente):** caída antes de aceptar (la llamada sigue timbrando a otros), caída justo tras aceptar antes de puenteo (reversión automática a `DISTRIBUTING`) y **barrido de heartbeats expirados (`sweepStaleAgents`)** ante caídas silenciosas de red.
- **Escenario 4 (Latencia `t0..t5`):** validación de orden monotónico `t0 <= t1 <= t2 <= t3 <= t4 <= t5`.
- **Escenario 5 (Webhooks duplicados + Idempotencia End-to-End):** 5 envíos paralelos del mismo `externalCallId` → **1 llamada creada**, **4 deduplicadas**; además, reintentos de `accept`, `bridge`, `complete` y `hangup` por el mismo agente ganador retornan `idempotentReplay: true` sin duplicar contadores ni llamadas a telefonía.
- **Escenario 6 (Sin agentes disponibles):** transición `QUEUED` → promoción automática al liberarse un agente, y `UNASSIGNED` al expirar el timeout.
- **Adaptador Twilio & Validación de Errores:** rechazo `401` ante firma `X-Twilio-Signature` inválida, aceptación `202` ante firma HMAC-SHA1 válida, `400` en UUID malformados y `409` en correos duplicados (`GlobalExceptionFilter`).

**Benchmark local 500 llamadas concurrentes (`npm run test:load-500`):**
```text
[1/4] Ingested 500/500 calls (HTTP 202) in 956 ms (523 req/s)
[2/4] All 500 calls distributed by BullMQ workers in 3369 ms
[3/4] Concurrent claim race across 20 calls (3 contenders each): 20 unique winners, 0 double-claims
[4/4] PostgreSQL Integrity Audit:
      - Status breakdown: ASSIGNED=20, DISTRIBUTING=480
      - Duplicate assignments: 0
      - Distribution Latency (t3 - t1): p50=1795 ms | p95=2540 ms | p99=2689 ms | max=2777 ms
      - End-to-End Assign (t5 - t1):   p50=3371 ms | p95=3397 ms
✅ BENCHMARK PASSED: 500/500 calls processed with 0 duplicate assignments.
```

---

## Métricas del Panel de Monitoreo

Además de los indicadores mínimos exigidos (llamadas entrantes, en distribución, asignadas, sin respuesta, agentes disponibles/ocupados, tiempo promedio de asignación, tiempo de timbre y latencia de conexión del proveedor), se añadieron métricas operativas clave para operar un contact center real:
- **Latencia de distribución `p50 / p95 / p99` (`t3 - t1`):** El promedio oculta colas largas; el `p95` alerta inmediatamente si los workers o el pool SQL se saturan.
- **Tasa de aceptación (`%`) y tasa de abandono (`%`):** Permiten detectar falta de capacidad de agentes por campaña/vertical antes de desperdiciar inversión publicitaria.
- **Llamadas en cola (`QUEUED`):** Señal temprana de déficit de agentes disponibles en tiempo real.

---

## Implementado vs. Propuestas Futuras y Limitaciones Conocidas

### Implementado en este MVP
- Stack 100% dockerizado en una misma red (`call-dispatcher-net`): PostgreSQL 16, Redis 7, API NestJS y Frontend Next.js con `docker compose up --build -d`.
- Motor hexagonal completo (Dominio puro + FSM + `SimultaneousRingStrategy` + Puertos).
- Concurrencia atómica SQL + idempotencia end-to-end (webhooks + `accept/bridge/complete/hangup`) + cola BullMQ acotada (`concurrency=25`, `pool=25`).
- WebSockets en tiempo real (Socket.IO), heartbeats, recuperación de desconexión pre/post-aceptación y barrido de heartbeats expirados (`sweepStaleAgents`).
- `SimulatorTelephonyAdapter` + `TwilioTelephonyAdapter` (con validación HMAC-SHA1 real).
- Dashboard Next.js interactivo con gestión de agentes, simulador de carrera de 3 agentes, botón en vivo **Ráfaga 500**, modal buscable de llamadas timbrando y tabla en vivo.
- Suite automatizada (15 tests) + script de carga de 500 llamadas.

### Limitaciones Conocidas y Mejoras para Producción
- **Instancia única de Socket.IO en local:** Para escalado horizontal multi-pod requiere habilitar `@socket.io/redis-adapter`.
- **Sin autenticación/RBAC en el MVP:** Se omitió intencionalmente para priorizar concurrencia, consistencia y pruebas; en producción se añadiría JWT + roles (`ADMIN`, `SUPERVISOR`, `AGENT`) y un Banco de Llamadas Perdidas por agente.
- **Puenteo SIP/WebRTC real:** `TwilioTelephonyAdapter.bridgeCallToAgent` documenta la llamada REST/TwiML sin contratar créditos telefónicos pagos.
- **Pool compartido sin PgBouncer:** En producción se desplegaría PgBouncer / **Amazon RDS Proxy** en modo *transaction pooling* y workers desacoplados del servidor HTTP.
- **Evolución Enterprise (Microservicios + Colas + AWS):** Ver hoja de ruta completa en [`docs/ENTERPRISE_SCALING_AWS.md`](./docs/ENTERPRISE_SCALING_AWS.md) (descomposición en 6 microservicios sobre ECS Fargate, Amazon SQS FIFO / MSK Kafka + DLQ, Aurora PostgreSQL Multi-AZ, ElastiCache Redis, Outbox Pattern y estimación de costos).

---

## Transparencia sobre Uso de Herramientas de IA

Durante el desarrollo e investigación se utilizaron herramientas de IA de forma transparente y verificada:
- **Gemini Deep Research:** Se utilizó de forma intensiva para investigar regulaciones vigentes de telecomunicaciones en EE. UU. (**TCPA / PEWC, A2P 10DLC, TSR Safe Harbor, listas DNC y restricciones anti-snowshoeing**) y contrastar hipótesis, tasas de respuesta, costos y tiempos reales de aprobación de carriers contra fuentes reales de la industria (*Hiya State of the Call 2026*, *First Orion*, *PLOS ONE*, *RumbleUp*, *MIT/HBR* y documentación oficial de *Twilio*).
- **Antigravity (Gemini):** Se utilizó como copiloto de ingeniería para acelerar el *scaffolding* del monorepo (NestJS, Docker Compose multi-servicio, Next.js, esquema SQL y suite de pruebas) y estructurar la documentación técnica.

Todas las decisiones de arquitectura (Arquitectura Hexagonal, bloqueo atómico SQL `WHERE status='DISTRIBUTING'`, ordenamiento determinista `ORDER BY id ASC FOR UPDATE` tras diagnosticar deadlocks `40P01` en la prueba real de 500 llamadas, *coalescing* de métricas, idempotencia end-to-end y blindaje del Reto 1) fueron validadas mediante pruebas ejecutadas localmente y están listas para sustentación técnica detallada.
