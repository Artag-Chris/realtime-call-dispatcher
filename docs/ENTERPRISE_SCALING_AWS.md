# Plan de Escalado Enterprise: Microservicios, Colas Distribuidas y Arquitectura en AWS

Este documento detalla la evolución arquitectónica de **Real-Time Call Dispatcher** desde el MVP actual (**Monolito Modular Hexagonal**) hacia una arquitectura **Enterprise basada en Microservicios, orientada a eventos y desplegada en AWS**, diseñada para soportar **10,000 a 50,000+ llamadas concurrentes**, alta disponibilidad Multi-AZ y aislamiento multi-tenant.

---

## 1. Criterio de Ingeniería: ¿Por qué Monolito Modular hoy y Microservicios mañana?

Elegir un **Monolito Modular con Arquitectura Hexagonal** en el MVP fue una decisión deliberada: evita la sobrecarga operativa de red distribuida, despliegues múltiples y trazabilidad cruzada en fase temprana, **sin sacrificar la capacidad de escalar**.

Porque el dominio (`domain/`), los puertos (`TelephonyPort`, `QueuePort`, `RealtimeGatewayPort`) y los casos de uso ya están estrictamente desacoplados, cada módulo puede extraerse a un microservicio independiente **sin reescribir la lógica de negocio** en cuanto se alcancen estos umbrales reales (*triggers* de migración):

| Señal / Umbral Operativo | Acción de Escalado |
| :--- | :--- |
| **`> 1,000` agentes conectados simultáneamente** o necesidad de múltiples réplicas del API | Activar `@socket.io/redis-adapter` en ElastiCache y separar `realtime-gateway-service`. |
| **Picos `> 2,000` llamadas/minuto** con latencia `p95` de distribución `> 500 ms` | Extraer `telephony-ingestion-service` y escalar `call-routing-worker` horizontalmente por profundidad de cola. |
| **Consultas de dashboard/reportes compitiendo con `atomicClaimCall`** | Aplicar **CQRS**: mover analítica y percentiles a réplicas de lectura / S3 + ClickHouse o Athena. |
| **Múltiples equipos trabajando en paralelo** (Telefonía, Contactabilidad/SMS, Billing, Ops) | Separar en microservicios con despliegues, pipelines CI/CD y SLAs independientes. |

---

## 2. Arquitectura Enterprise Objetivo en AWS

```mermaid
flowchart TB
  subgraph Edge["Edge & Seguridad (AWS)"]
    R53["Route 53 (DNS + Failover)"] --> WAF["AWS WAF (Rate Limit + DDoS)"]
    WAF --> CF["CloudFront CDN"]
    WAF --> ALB["Application Load Balancer (HTTPS / WSS)"]
  end

  subgraph Frontend["Capa Web"]
    CF --> WEB["Next.js Dashboard & Agent Console (ECS Fargate / Amplify)"]
  end

  subgraph Services["Microservicios Independientes (ECS Fargate Multi-AZ)"]
    ALB --> INGEST["1. telephony-ingestion-service\n(HMAC/Ed25519 + Dedup -> 202)"]
    ALB --> CLAIM["3. claim-engine-service\n(ACID Claim + RBAC/JWT)"]
    ALB --> WS["4. realtime-gateway-service\n(Socket.IO + Redis Adapter)"]
  end

  subgraph Messaging["Colas y Bus de Eventos (Desacoplamiento & Backpressure)"]
    INGEST --> SQS_IN["Amazon SQS FIFO\n(calls-incoming.fifo + DLQ)"]
    SQS_IN --> ROUTER["2. call-routing-worker\n(Auto-scaling por Queue Depth)"]
    ROUTER --> EB["Amazon EventBridge / MSK Kafka\n(call.assigned, call.missed, call.completed)"]
    EB --> RECOVERY["5. contactability-recovery-service\n(TCPA/DNC + SMS A2P 10DLC + Callback)"]
    EB --> FIREHOSE["6. Kinesis Data Firehose\n(Analytics & CDR Audit)"]
  end

  subgraph Data["Persistencia, Caché y Analítica (Multi-AZ)"]
    CLAIM --> PROXY["Amazon RDS Proxy\n(Transaction Pooling)"]
    ROUTER --> PROXY
    INGEST --> PROXY
    PROXY --> AURORA[("Amazon Aurora PostgreSQL\nWriter + Read Replicas")]
    WS <--> REDIS[("Amazon ElastiCache for Redis\nPub/Sub + Presencia + Heartbeats")]
    FIREHOSE --> S3[("Amazon S3 Parquet + Athena / ClickHouse")]
  end
```

---

## 3. Descomposición en Microservicios (Extracción Natural del Monolito)

1. **`telephony-ingestion-service` (ECS Fargate o AWS Lambda):**
   - **Responsabilidad única:** recibir webhooks de Twilio, Telnyx u otros carriers, validar firmas criptográficas (`X-Twilio-Signature` HMAC-SHA1 / Ed25519), registrar idempotencia y publicar en **Amazon SQS FIFO** respondiendo `HTTP 202 Accepted` en `< 20 ms`.
   - **Por qué separarlo:** absorbe tormentas de webhooks (incluso 50,000 req/min) sin afectar nunca las transacciones de aceptación de agentes ni los WebSockets.
2. **`call-routing-worker` (ECS Fargate con Auto-Scaling por cola):**
   - **Responsabilidad única:** consumir de SQS FIFO, evaluar reglas de campaña/vertical/estrategia (`SimultaneousRing`, `RoundRobin`, `WeightedSkill`), gestionar timers duraderos (`25s` timbre / `20s` cola vía **AWS Step Functions** o colas con delay) y publicar eventos de broadcast.
   - **Escalado:** política Target Tracking sobre `ApproximateNumberOfMessagesVisible` en SQS (escala de 2 a 50 tareas en segundos ante ráfagas).
3. **`claim-engine-service` (ECS Fargate — Ruta Crítica ACID):**
   - **Responsabilidad única:** procesar `POST /api/calls/:id/accept` con transacción atómica SQL (`UPDATE calls ... WHERE status = 'DISTRIBUTING'`) y gestión de agentes/RBAC.
   - **Protección de BD:** conectado a través de **Amazon RDS Proxy** (equivalente administrado de PgBouncer) hacia **Amazon Aurora PostgreSQL**, permitiendo miles de conexiones concurrentes sin agotar `max_connections`.
4. **`realtime-gateway-service` (ECS Fargate + ElastiCache Redis):**
   - **Responsabilidad única:** mantener conexiones WebSocket persistentes (`Socket.IO` con `@socket.io/redis-adapter`), presencia de agentes en Redis (TTL automático por heartbeat) y broadcast en tiempo real (`call:incoming`, `call:cancelled`).
   - **Aislamiento:** si hay un pico de conexiones de agentes o reconexiones masivas, no compite por CPU/memoria con el motor SQL ni con la ingesta.
5. **`contactability-recovery-service` (Integración Reto 1 ↔ Reto 2):**
   - **Responsabilidad única:** escuchar eventos `call.no_answer`, `call.unassigned` y `call.hung_up` desde EventBridge/Kafka, validar cumplimiento **TCPA / DNC / horario local (8am–9pm)** + *Line Type Lookup*, y disparar SMS A2P 10DLC o alimentación al **Banco de Llamadas Perdidas**.
6. **`analytics-telemetry-pipeline` (CQRS):**
   - **Responsabilidad única:** recibir stream de eventos (`t0..t5`, CDRs, disposiciones AMD) vía **Kinesis Data Firehose** hacia **S3 (Parquet) + Athena / ClickHouse** para reportes históricos y cálculo de `p50/p95/p99` sin cargar la base transaccional Aurora.

---

## 4. Evolución del Sistema de Colas (BullMQ → SQS FIFO / Amazon MSK)

Gracias a que el dominio depende únicamente de `QueuePort`, el motor de colas puede evolucionar progresivamente sin cambiar la lógica de negocio:

| Etapa | Tecnología | Cuándo elegirla | Garantías Clave |
| :--- | :--- | :--- | :--- |
| **Etapa 1 (MVP / Local)** | **Redis + BullMQ** | Hasta ~2,000–5,000 llamadas/min; equipo pequeño. | Baja latencia (`< 5 ms`), `jobId` determinista y timers diferidos nativos. |
| **Etapa 2 (Scale-Up AWS)** | **Amazon SQS FIFO + DLQ** | 5,000 a 50,000+ llamadas/min; cero mantenimiento de brokers. | **`MessageDeduplicationId`** nativo (ventana de 5 min), orden estricto por `MessageGroupId` (ej. por `campaign_id`), **Dead Letter Queue (DLQ)** automática tras N reintentos y escalado infinito sin administrar servidores. |
| **Etapa 3 (Enterprise Multi-Consumidor)** | **Amazon MSK (Kafka) + EventBridge** | Múltiples consumidores independientes (routing, billing en vivo, detección de fraude, modelos IA, auditoría legal). | Retención configurable de eventos, *replay* histórico ante bugs y desacople total entre productores y consumidores. |

---

## 5. Resiliencia, Seguridad y Observabilidad Enterprise en AWS

- **Alta Disponibilidad Multi-AZ y Multi-Región:**
  - ECS Fargate desplegado en al menos **3 Availability Zones** (`us-east-1a/b/c`).
  - **Aurora PostgreSQL Multi-AZ** con failover automático `< 30 s` y *Aurora Global Database* si se requiere RPO `< 1 s` ante caída regional.
  - **ElastiCache Redis** en modo *Replication Group* Multi-AZ con *Automatic Failover*.
- **Patrones de Resiliencia:**
  - **Dead Letter Queues (DLQ)** con alarmas en CloudWatch para inspeccionar y reprocesar webhooks fallidos sin pérdida de datos.
  - **Outbox Pattern:** escribir el evento en tabla `outbox_events` dentro de la misma transacción ACID de `atomicClaimCall` y publicarlo a EventBridge/SQS mediante *Change Data Capture* (DMS/Debezium), garantizando entrega *at-least-once* incluso si el proceso cae entre el `COMMIT` y el `publish`.
  - **Circuit Breakers:** aislar llamadas a proveedores externos (Twilio/Telnyx/Hiya/DNC) para que una degradación externa nunca bloquee el enrutamiento interno.
- **Seguridad y Cumplimiento:**
  - **VPC privada** (Aurora, ElastiCache y workers sin IP pública; solo ALB/CloudFront expuestos).
  - **AWS Secrets Manager + IAM Roles for Tasks (IRSA):** rotación automática de credenciales de BD y tokens de telefonía, cero secretos en `.env`.
  - **Cifrado KMS** en reposo (Aurora, SQS, S3, ElastiCache) y TLS 1.3 en tránsito, crítico para datos PII de prospectos de seguros en EE. UU.
- **Observabilidad (OpenTelemetry):**
  - Trazas distribuidas propagando `call_id` como `correlationId` desde el webhook en `telephony-ingestion` → SQS → `call-routing-worker` → `realtime-gateway` → `claim-engine` (exportado a **AWS X-Ray / Datadog / Grafana Tempo**).
  - Alarmas SLO automáticas: `p95(t3 - t1) > 500 ms`, `DLQ depth > 0`, `RDS Proxy connections > 80%`, `5xx rate > 0.5%`.

---

## 6. Estimación Referencial de Costos Mensuales en AWS (Orden de Magnitud)

| Perfil de Tráfico | Topología Recomendada | Costo Estimado / Mes (USD) |
| :--- | :--- | :---: |
| **Piloto / Startup (< 50k llamadas/mes)** | 2 tareas ECS Fargate (API/WS + Worker) + Aurora Serverless v2 (0.5–2 ACU) + ElastiCache `t4g.small` + SQS | **\$180 – \$350 / mes** |
| **Crecimiento (500k llamadas/mes)** | Microservicios separados en ECS Fargate Multi-AZ + RDS Proxy + Aurora (`db.r6g.large`) + ElastiCache Multi-AZ + SQS FIFO + CloudWatch | **\$900 – \$1,800 / mes** |
| **Enterprise (5M+ llamadas/mes)** | Multi-AZ con Auto-Scaling agresivo + Aurora Cluster + Read Replicas + MSK/EventBridge + Kinesis/S3 Analytics + WAF | **\$3,500 – \$7,500+ / mes** |
