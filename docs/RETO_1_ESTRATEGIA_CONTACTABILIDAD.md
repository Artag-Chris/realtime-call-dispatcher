# Reto 1: Estrategia Integral para Mejorar la Contactabilidad de Leads en EE. UU.

> **Contexto:** la plataforma comercializa y distribuye leads de seguros en Estados Unidos hacia agentes comerciales que operan mediante dialers automáticos y flujos de llamadas. Este documento presenta un diagnóstico técnico-comercial, la separación de esferas de control, el análisis de alternativas tecnológicas con costos en orden de magnitud, la arquitectura propuesta, el marco de medición y el plan de ejecución para incrementar la contactabilidad efectiva en un **+30%**.

---

## 1. Diagnóstico del Problema y Esferas de Control

En el mercado de seguros de EE. UU. (Medicare, ACA/Health, Final Expense, Auto), una caída sostenida en la tasa de respuesta rara vez tiene una única causa. Para diseñar un producto viable dentro de la plataforma —sin prometer resolver lo que depende de terceros— es imprescindible separar el problema en tres esferas:

| Esfera | Qué ocurre aquí | Qué puede hacer la plataforma |
| :--- | :--- | :--- |
| **1. Control Directo la plataforma (Plataforma SaaS)** | Captura del lead en el funnel, consentimiento TCPA, latencia entre registro y primer intento (*Speed-to-Lead*), envío de SMS/WhatsApp/Email previo, programación de callbacks, priorización por zona horaria y enrutamiento de llamadas entrantes. | **Control total.** Puede construir productos nativos de orquestación previa al marcaje, validación de teléfonos, consentimiento auditable y *Smart Callback*. |
| **2. Esfera del Agente (Operación y Dialer)** | Selección del dialer externo (Five9, Vicidial, Convoso, RingCentral), tamaño del pool de DIDs (números salientes), agresividad de cadencias de reintento y disciplina operativa de sus agentes. | **Control indirecto / habilitación.** la plataforma puede ofrecer un *DID Health Monitor*, recomendaciones de cadencia anti-fatiga, integración por webhook con dialers o proveer su propio *Contact Cloud* (números gestionados). |
| **3. Terceros y Regulación EE. UU.** | Motores de analítica anti-spam de carriers (Hiya para AT&T, First Orion para T-Mobile, TNS para Verizon), firma criptográfica STIR/SHAKEN, filtros de iOS/Android ("Silence Unknown Callers") y marco legal **TCPA / FCC / DNC**. | **Sin control directo; requiere integración y cumplimiento.** Se mitiga integrando carriers Tier-1 con *Attestation A*, registro de identidad (*Branded Calling*) y guardrails legales estrictos. |

---

## 2. Hipótesis sobre las Causas Principales

Con base en benchmarks de la industria de *lead generation* de seguros en EE. UU., formulamos cinco hipótesis priorizadas por impacto estimado en oportunidades perdidas:

1. **H1 — Etiquetado "Spam Likely" / "Scam Likely" en operadoras (~32% del problema):** Los agentes marcan alto volumen desde pools reducidos de DIDs sin rotación ni monitoreo. Cuando un número supera ~50–100 llamadas/día con baja duración promedio (*Short Duration Calls*), Hiya/First Orion/TNS lo degradan.
2. **H2 — Falta de contexto previo al marcaje (~26%):** El prospecto llena un formulario y recibe una llamada de un número desconocido sin saber que corresponde a su cotización de seguro, disparando el rechazo inmediato o el desvío a buzón.
3. **H3 — Latencia en el primer intento (*Speed-to-Lead*) (~18%):** Cuando pasan más de 5 minutos entre el *submit* del formulario y la llamada del agente, el prospecto abandona el contexto de compra o ya fue contactado por competidores.
4. **H4 — Horarios subóptimos y fatiga del dialer (~15%):** Reintentos mecánicos fuera de ventanas de alta respuesta local o exceso de intentos diarios que queman tanto al lead como la reputación del DID.
5. **H5 — Calidad de datos, números desconectados o bloqueos DNC (~9%):** Teléfonos inválidos, líneas *landline/VoIP* no aptas para SMS o números registrados en listas *National/State Do Not Call*.

### ¿Cómo diagnosticaríamos exactamente por qué no contestan?
Antes de invertir en integraciones costosas, instrumentaríamos un **Pipeline de Diagnóstico de 14 días**:
1. **Descomposición de códigos SIP / Disposition:** Separar *No Answer* (timbró pero no contestó) vs. *Busy/Rejected* (rechazo inmediato < 3s, señal fuerte de etiqueta Spam) vs. *Carrier Block / SIP 603/607/608* (bloqueo de red) vs. *Invalid Number*.
2. **Auditoría de reputación de DIDs:** Consultar los números activos de los agentes contra APIs de reputación (Numeracle / Hiya / TNS) y cruzar el estado (`Clean` vs `Spam Likely`) contra la tasa de respuesta por DID.
3. **Análisis de cohortes por *Speed-to-Lead* y hora local:** Medir la curva de *Answer Rate* en cubetas (`< 1 min`, `1–5 min`, `5–30 min`, `> 30 min`) y por franja horaria del prospecto.
4. **Control de línea telefónica (*Line Type Lookup*):** Identificar qué porcentaje de leads son móviles reales vs. VoIP/landline/inválidos.

### Datos que pediríamos a la plataforma y supuestos actuales
Para validar estas hipótesis con datos reales, solicitaríamos a la plataforma:
- Logs de los últimos 60–90 días de leads entregados (timestamp de creación, estado/código de área, vertical, campaña).
- CDRs (*Call Detail Records*) o disposiciones de los dialers de agentes (intentos por lead, duración de llamada, códigos de terminación, DID utilizado).
- Tasa base actual de contactabilidad (desglosada por vertical y cliente/agencia) y costo promedio de adquisición del lead (CPL).
- Texto exacto de consentimiento TCPA en los funnels actuales (para verificar si ya incluye consentimiento expreso para SMS y llamadas automatizadas *one-to-one*).

**Supuestos de trabajo mientras no disponemos de esos datos:**
- La tasa base de contacto efectivo actual se ubica entre **15% y 22%** (típico en seguros EE. UU. outbound).
- Los funnels de la plataforma capturan consentimiento TCPA explícito o pueden actualizarse en < 1 sprint para capturar *Prior Express Written Consent* (PEWC) auditable (ej. TrustedForm/Jornaya).
- Un porcentaje relevante de leads se entrega a agentes con dialers heterogéneos, por lo que la Fase 1 no debe obligar a todos los agentes a migrar su dialer desde el día 1.

---

## 3. Investigación de Alternativas Tecnológicas y Cumplimiento EE. UU.

| Alternativa | Descripción Técnica | Impacto Esperado | Complejidad | Consideración Regulatoria (EE. UU.) |
| :--- | :--- | :---: | :---: | :--- |
| **SMS Pre-Llamada (Contextual + Confirmación)** | Envío automático de SMS 15–30s antes del marcaje indicando quién llama, motivo y desde qué número, con opción de responder o agendar. | **Muy Alto (88/100)** | **Baja** | Requiere **TCPA PEWC**, registro **A2P 10DLC** (The Campaign Registry) y manejo automático de `STOP`/`HELP`. |
| **Monitoreo Spam y Rotación Saludable de DIDs** | Auditoría diaria de reputación de números salientes en AT&T/Verizon/T-Mobile, cuarentena automática de DIDs marcados y *Local Presence* moderado. | **Alto (84/100)** | **Media** | Cumplir reglas FCC contra *spoofing* (Truth in Caller ID Act): solo usar DIDs legítimos propiedad del agente/plataforma. |
| **Smart Callback / Inbound Click-to-Call** | Enlace en el SMS o en la *thank-you page* del funnel que dispara una llamada **entrante** (iniciada por el prospecto) hacia el motor de distribución en tiempo real (Reto 2). | **Alto (79/100)** | **Baja–Media** | **Ventaja legal clave:** las llamadas iniciadas por el prospecto (*inbound*) eliminan gran parte del riesgo de bloqueo Spam y fricción TCPA outbound. |
| **STIR/SHAKEN (Attestation A) + Branded Calling (CNAM/RCD)** | Firma criptográfica en origen y despliegue del nombre/logo verificado de la agencia en pantalla móvil (Hiya Connect / First Orion Inform). | **Medio–Alto (74/100)** | **Media–Alta** | Requiere verificación KYC/vetting empresarial ante carriers y consistencia estricta del caso de uso. |
| **Motor de Ventanas Horarias + Priorización IA** | Modelo de *scoring* que ordena la cola de marcación según zona horaria local, tipo de línea, historial de apertura SMS y ventanas de mayor *Answer Rate*. | **Medio (68/100)** | **Media** | Enforce automático de ventanas legales TCPA (**8:00 AM – 9:00 PM hora local** del prospecto) y restricciones estatales más estrictas (ej. Florida/Oklahoma). |
| **Line Type Lookup + DNC Scrubbing Pre-Entrega** | Validación en tiempo real de carrier/tipo de línea y cruce contra listas *National DNC* y *Internal DNC* antes de despachar al agente. | **Medio (62/100)** | **Baja** | Obligatorio para mitigar multas TCPA (\$500 a \$1,500 USD por infracción). |

---

## 4. Propuesta de Solución: Producto **"Connect Shield"**

En lugar de construir un dialer monolítico desde cero, proponemos convertir la solución en un **módulo SaaS comercializable dentro de la plataforma ("Connect Shield")** con tres pilares progresivos:

1. **Pilar 1 — Pre-Call Trust & Smart Callback (Control Directo la plataforma):**
   - Al ingresar un lead con consentimiento TCPA verificado, la plataforma ejecuta en `< 1s`: validación de línea + *DNC scrub* + envío de SMS contextual A2P 10DLC anunciando la llamada entrante del agente asignado y ofreciendo un botón/enlace de **Callback Inmediato** (que conecta directo con el motor de distribución en tiempo real del Reto 2).
2. **Pilar 2 — DID Reputation Shield (Habilitación al Agente):**
   - Panel donde los agentes registran sus DIDs (o alquilan pools gestionados vía Twilio/Telnyx). Un job diario consulta reputación en carriers, alerta cuando un número cae en *Spam Likely*, sugiere reemplazo automático y aplica reglas de *throttling* (< 50 llamadas/DID/día).
3. **Pilar 3 — Verified Identity & Adaptive Cadence:**
   - Enrutamiento de llamadas con **STIR/SHAKEN Attestation A** y *Branded Calling* para agencias tier Pro/Enterprise, más un recomendador de ventana horaria óptima por estado/zona horaria.

### Arquitectura de Componentes

```mermaid
flowchart LR
  Lead[Funnel Lead + TCPA Consent] --> Ingest[Lead Intake & Compliance Guard]
  Ingest --> Lookup[Line Lookup + DNC Scrub]
  Lookup --> Orchestrator[Connect Shield Orchestrator]
  Orchestrator --> SMS[A2P 10DLC Pre-Call SMS]
  Orchestrator --> Callback[Smart Callback Link -> Reto 2 Dispatcher]
  Orchestrator --> DialerSync[Webhook / API hacia Dialer del Agente]
  DIDMon[DID Reputation Monitor Cron] --> Carriers[Hiya / Numeracle / Twilio Lookup]
  DIDMon --> Alerts[Alertas + Cuarentena DID]
  SMS --> Telemetry[(Analytics & Attribution Store)]
  Callback --> Telemetry
  DialerSync --> Telemetry
  Telemetry --> Dashboard[Panel de Contactabilidad & A/B Tests]
```

### Modelo de Comercialización dentro de la plataforma
- **Incluido en el plan Base (Retención):** Validación de teléfono, respeto de zona horaria TCPA y enlace básico de *Smart Callback*.
- **Add-on "Connect Shield Pro" (Monetización recurrente / uso):** SMS pre-llamada A2P 10DLC, monitoreo automático de reputación de hasta N DIDs y reportes de contactabilidad por campaña (ej. fee mensual por agencia + *pass-through* con margen por SMS/minuto).
- **Tier Enterprise:** Pool gestionado de DIDs con rotación automática, *STIR/SHAKEN A* y *Branded Calling*.

---

## 5. Proveedores, Servicios y Costos (Orden de Magnitud)

| Capacidad | Proveedores Recomendados | Costo Estimado (Orden de Magnitud) | Notas de Integración |
| :--- | :--- | :--- | :--- |
| **Telefonía Programable, SMS A2P 10DLC y STIR/SHAKEN A** | **Twilio** o **Telnyx** | SMS: **\$0.004 – \$0.008 / SMS** (+ carrier fees ~\$0.003)<br>DID local: **\$1.00 – \$1.15 / mes**<br>Voz saliente/entrante: **\$0.007 – \$0.014 / min**<br>Registro A2P 10DLC: **\$4 – \$15 / mes** por campaña | Telnyx suele ser ~30–40% más económico a escala; Twilio ofrece ecosistema y documentación más maduros. |
| **Monitoreo de Reputación Spam & Remediación** | **Numeracle**, **Hiya** o **First Orion** | Monitoreo de DIDs: **\$0.50 – \$2.00 / DID / mes** (o planes desde **\$300 – \$1,000 / mes**)<br>Branded Calling: **\$0.02 – \$0.06 / llamada presentada** | Recomendado iniciar con monitoreo de reputación; habilitar Branded Calling solo en segmentos de alto ticket (ej. Medicare/Life). |
| **Phone Lookup (Line Type / Carrier)** | **Twilio Lookup v2** o **Telnyx Number Lookup** | **\$0.005 – \$0.01 / consulta** | Ejecutar 1 vez por lead único al ingresar al funnel. |
| **Cumplimiento TCPA & DNC Scrubbing** | **TrustedForm (ActiveProspect)** / **Jornaya** + **DNC.com / PossibleNOW** | Certificado consentimiento: **\$0.05 – \$0.15 / lead**<br>DNC Scrubbing: **\$200 – \$600 / mes** (según volumen) | Indispensable para proteger legalmente tanto a la plataforma como a las agencias compradoras. |

**Ejemplo económico (10,000 leads/mes):**
- Lookup (\$50–\$100) + 1 SMS pre-llamada (\$80–\$110) + Monitoreo de 50 DIDs (\$100–\$200) ≈ **\$250 – \$450/mes** en costos variables de infraestructura (~**\$0.03–\$0.045 por lead**), marginal frente a un CPL de seguros en EE. UU. (\$15–\$60+ USD).

---

## 6. Sistema de Medición y Métricas de Éxito

Todas las métricas se calculan sobre eventos estructurados en el *Analytics Store* vinculando `lead_id`, `did_id`, `agent_id` y `campaign_id`:

| Métrica | Fórmula | Fuente de Datos | Qué decisión dispara |
| :--- | :--- | :--- | :--- |
| **Tasa de Contacto Efectivo (*Effective Contact Rate* — KPI Principal)** | `(Leads únicos con conversación >= 30s) / (Total leads válidos entregados) × 100` | CDRs del dialer / Reto 2 + tabla `leads` | Mide el éxito real del **+30%** (evita inflar números con buzones de voz). |
| **Tasa de Respuesta (*Answer Seizure Ratio — ASR*)** | `(Llamadas contestadas por humano) / (Total intentos de marcación) × 100` | Webhooks de estado de llamada + AMD (*Answering Machine Detection*) | Detecta degradación inmediata de carriers o DIDs. |
| **Tasa de DIDs Marcados como Spam** | `(DIDs con flag Spam/Scam) / (Total DIDs activos) × 100` | API de reputación (Numeracle/Hiya) | Dispara cuarentena y rotación automática del DID afectado. |
| **Speed-to-Lead (p50 y p95)** | `timestamp(primer_intento_contacto) - timestamp(lead_creado)` | Logs de ingesta la plataforma + primer evento de marcación | Identifica cuellos de botella en entrega o falta de agentes disponibles. |
| **Tasa de Conversión de Smart Callback** | `(Llamadas entrantes vía enlace Callback) / (SMS pre-llamada entregados) × 100` | Eventos SMS + motor de distribución en tiempo real (Reto 2) | Valida copy del SMS y fricción del flujo de agendamiento. |
| **Tasa de Opt-Out SMS (`STOP`)** | `(Respuestas STOP) / (SMS entregados) × 100` | Webhooks entrantes de Twilio/Telnyx | Guardrail de calidad: si supera **2–3%**, ajustar mensaje o frecuencia. |
| **Costo por Contacto Efectivo** | `(Costo leads + Costo Connect Shield) / (Total contactos efectivos)` | Facturación APIs + tabla `leads` | Demuestra ROI positivo para comercializar el producto a agencias. |

---

## 7. Plan de Implementación y Priorización

| Fase | Horizonte | Alcance | Viabilidad / Complejidad |
| :--- | :---: | :--- | :--- |
| **Fase 1 (Quick Wins + Medición)** | Semanas 1–3 | Instrumentación de línea base, *Line Type Lookup*, verificación TCPA/DNC, **SMS Pre-Llamada A2P 10DLC** con enlace a **Smart Callback** (conectado al motor del Reto 2) y experimento A/B controlado. | **Alta viabilidad / Baja complejidad.** Mayor retorno inmediato y 100% bajo control de la plataforma. |
| **Fase 2 (Salud de Marcación)** | Semanas 4–7 | **DID Reputation Monitor**, alertas en dashboard para agentes, reglas de cadencia anti-fatiga por zona horaria y rotación automática en pools gestionados. | **Alta viabilidad / Media complejidad.** Requiere integración con proveedor de reputación y webhooks de dialers. |
| **Fase 3 (Identidad Verificada e IA)** | Semanas 8–12 | **STIR/SHAKEN Attestation A**, piloto de **Branded Calling** en verticales de alto margen y modelo de priorización por ventana horaria óptima. | **Media viabilidad / Media–Alta complejidad.** Depende de vetting de carriers y volumen histórico limpio. |

---

## 8. Pregunta Final: Plan de Acción para Lograr +30% de Contactabilidad

> **Pregunta:** *Si mañana te damos la responsabilidad de mejorar la contactabilidad de nuestra plataforma en un 30%, ¿qué desarrollarías primero, cómo lo implementarías, qué medirías y por qué?*

### Línea base contra la que mediría el +30%
Mediría el **+30% relativo** sobre la **Tasa de Contacto Efectivo** (*Effective Contact Rate*: porcentaje de leads únicos entregados que logran una conversación bidireccional con un agente de **≥ 30 segundos** dentro de las primeras 72 horas), calculada contra el **promedio móvil de los últimos 30 días** segmentado por vertical y campaña.
- *Ejemplo concreto:* si la línea base actual es **18.0%**, la meta de +30% relativo es alcanzar **23.4%** (+5.4 puntos porcentuales), validada mediante un **experimento A/B con grupo de control (20% holdout)** para aislar estacionalidad y cambios de tráfico.

### ¿Qué desarrollaría primero y por qué?
Desarrollaría primero dos capacidades combinadas en un ciclo de **2–3 semanas** porque están **100% bajo control directo de la plataforma**, no requieren reemplazar el dialer de cada agencia y atacan los dos factores que concentran > 50% de la pérdida (desconfianza ante números desconocidos + bloqueos Spam en outbound):

1. **Orquestador de SMS Pre-Llamada Contextual (A2P 10DLC) + Smart Callback Entrante:**
   - Al instante de crearse el lead (`< 2s`), validamos el número (*Line Lookup* + *DNC scrub* + ventana horaria TCPA) y enviamos un SMS personalizado con el nombre del prospecto, el seguro cotizado, el nombre del agente y el número desde el que recibirá la llamada — más un botón/enlace de **"Hablar ahora"** que dispara una llamada entrante directo al motor de distribución en tiempo real (Reto 2).
   - **Por qué primero:** elimina la incertidumbre del número desconocido, convierte parte del tráfico outbound (propenso a *Spam Likely*) en tráfico **inbound de alta intención**, y tiene un costo marginal (~$0.01/lead).
2. **Monitor de Reputación de DIDs + Guardrails de Speed-to-Lead:**
   - En paralelo, auditamos los DIDs activos de las agencias piloto para detectar y retirar de inmediato cualquier número etiquetado como *Spam Likely*, mientras medimos y alertamos si el primer intento tarda más de 2 minutos.

### ¿Cómo lo implementaría?
- **Semana 1 (Instrumentación y Cumplimiento):** Definir línea base de 30 días, validar consentimiento TCPA en el funnel, registrar campaña A2P 10DLC en Twilio/Telnyx y habilitar *Line Lookup* + *DNC scrub*.
- **Semana 2 (MVP y Piloto A/B):** Desplegar el servicio de SMS Pre-Llamada + Smart Callback para 2–3 agencias piloto con asignación aleatoria **80% tratamiento / 20% control** sobre el mismo tráfico de campaña.
- **Semana 3 (Iteración con Datos):** Revisar resultados por cohorte, optimizar el *copy* del SMS y el timing (ej. SMS a los 10s, llamada a los 45s), y retirar DIDs degradados detectados en el monitoreo.

### ¿Qué mediría para decidir si escalar o pivotar?
- **Métrica primaria:** *Effective Contact Rate (≥ 30s)* del grupo tratamiento vs. grupo control (buscando significancia estadística p < 0.05).
- **Métricas diagnósticas:** *Answer Rate (ASR)*, *Speed-to-Lead p50/p95*, tasa de conversión del enlace *Smart Callback*, y porcentaje de DIDs con etiqueta *Spam Likely*.
- **Métricas guardrail:** tasa de `STOP`/opt-out en SMS (< 2.5%), quejas TCPA/DNC (0 tolerancia) y costo incremental por contacto efectivo.

Si la Fase 1 aporta entre +15% y +22% de mejora, el restante para consolidar y superar el **+30%** provendrá de la Fase 2 (rotación automática de DIDs saludables y cadencia inteligente por zona horaria), respaldado ya por evidencia empírica y retorno medido.
