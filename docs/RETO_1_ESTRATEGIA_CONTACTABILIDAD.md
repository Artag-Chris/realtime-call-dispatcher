# Reto 1: Estrategia Integral para Mejorar la Contactabilidad de Leads en EE. UU.

> **Contexto:** La plataforma comercializa y distribuye leads de seguros en Estados Unidos hacia agentes comerciales que operan mediante dialers automáticos y flujos de llamadas. Este documento presenta un diagnóstico técnico-comercial respaldado por benchmarks reales de la industria, la separación de esferas de control, el análisis de alternativas tecnológicas con costos en orden de magnitud, la arquitectura propuesta (**Connect Shield**), el marco de medición con *guardrails* y un plan de ejecución realista para incrementar la contactabilidad efectiva en un **+30% relativo**.

---

## 1. Diagnóstico del Problema y Esferas de Control

En el mercado de seguros de EE. UU. (Medicare, ACA/Health, Final Expense, Auto), **el 86% de las llamadas desde números desconocidos no son contestadas** (solo el 14% responde de inmediato, 41% espera buzón y 28% rechaza — *Hiya State of the Call 2026*). Incluso los números comerciales registrados únicamente en backend siguen sin respuesta un 45% de las veces (*First Orion*).

Para diseñar un producto viable —sin prometer controlar lo que depende de terceros— es imprescindible separar el problema en tres esferas:

| Esfera | Qué ocurre aquí | Qué puede hacer la plataforma |
| :--- | :--- | :--- |
| **1. Control Directo de la Plataforma (SaaS)** | Captura del lead en el funnel, consentimiento TCPA auditable, **Click-to-Call en la Thank-You Page**, validación de tipo de línea (*Line Type Lookup*) + DNC, latencia hasta el primer toque (*Speed-to-Lead*), envío de SMS contextual previo y enrutamiento de llamadas entrantes (Reto 2). | **Control total.** Puede construir productos nativos de higiene de datos, captura entrante inmediata y orquestación previa al marcaje. |
| **2. Esfera del Agente (Operación y Dialer)** | Selección del dialer externo (Five9, Vicidial, Convoso, RingCentral), propiedad de los DIDs salientes, disciplina de volumen (*pacing* `< 100 llamadas/día/DID`) y cadencia de reintentos. | **Control indirecto / habilitación.** Si el agente usa su propio dialer y DIDs, la plataforma **solo puede monitorear y alertar**; la cuarentena y el *pacing* automáticos solo son posibles cuando la plataforma aprovisiona o enruta los números mediante subcuentas CPaaS propias. |
| **3. Terceros y Regulación EE. UU.** | Motores de analítica anti-spam de operadoras (Hiya en AT&T, First Orion en T-Mobile, TNS en Verizon), firma criptográfica STIR/SHAKEN, registro obligatorio **A2P 10DLC** (The Campaign Registry) y marco legal **TCPA / TSR / DNC**. | **Sin control directo; requiere integración y cumplimiento.** Se mitiga integrando carriers Tier-1 con *Attestation A*, *Free Caller Registry*, *Branded Calling* selectivo y guardrails legales estrictos. |

---

## 2. Hipótesis sobre las Causas Principales

1. **H1 — Etiquetado "Spam Likely" / Bloqueo en operadoras (~32%):** Los agentes marcan alto volumen desde pocos DIDs (superando >100 llamadas/día/DID) o incurren en *snowshoeing* (rotación masiva de bloques de números), lo que los algoritmos de Hiya/First Orion/TNS penalizan activamente.
2. **H2 — Falta de contexto previo al marcaje (~26%):** El 47% de los prospectos rechaza llamadas sin un texto o correo previo y el 52% afirma tener mayor disposición a contestar tras recibir aviso previo (*Franchise Insights / MaxContact*).
3. **H3 — Latencia en el primer intento (*Speed-to-Lead*) (~18%):** Responder en `< 5 minutos` frente a `30 minutos` multiplica drásticamente la probabilidad relativa de contacto y calificación (*MIT / HBR*, recordando que el clásico `100x / 21x` es un multiplicador relativo en muestras específicas, no una tasa absoluta), y el 78% compra a la primera empresa que responde.
4. **H4 — Horarios subóptimos y fatiga de marcación (~15%):** Reintentos mecánicos fuera de ventanas locales de respuesta o exceso de llamadas cortas (`< 10s`) que degradan el puntaje del número.
5. **H5 — Mala higiene de línea (Landlines / Inválidos / DNC) (~9%):** Enviar SMS a teléfonos fijos genera errores masivos `30003 / 30005 / 30006` que degradan el *Trust Score* en A2P 10DLC y provocan bloqueos.

### Diagnóstico Empírico (14 días antes de escalar gasto)
1. **Descomposición de disposiciones + AMD:** Separar humanos reales (`Human Connected`) vs. buzones de voz (`AMD / Voicemail`) vs. rechazos `< 3s` vs. bloqueos SIP `603/607/608`.
2. **Auditoría de reputación de DIDs:** Cruzar el estado de reputación (`Clean` vs `Spam Likely`) y volumen diario por DID contra el *Answer Rate*.
3. **Cohortes de *Speed-to-Lead* y Tipo de Línea:** Medir tasa de contacto en cubetas (`< 1 min`, `1–5 min`, `5–30 min`, `> 30 min`) y porcentaje de móviles vs. fijos/VoIP.

### Datos solicitados y supuestos de partida
- **Datos solicitados:** Logs de 60–90 días de leads (timestamps, estado, vertical), CDRs del dialer (intentos, duración, AMD, DID usado), tasa base actual por vertical y texto exacto de opt-in TCPA en los funnels.
- **Supuestos:** Línea base de contacto humano efectivo entre **15% y 25%** para leads de seguros con consentimiento reciente (usaremos **18.0%** como referencia calibrada frente al 5.4%–9.9% de marcación en frío pura — *Gong / Belkins / First Orion*).

---

## 3. Investigación de Alternativas Tecnológicas y Riesgos Reales

| Alternativa | Descripción y Evidencia | Impacto | Riesgo / Trampa a Evitar |
| :--- | :--- | :---: | :--- |
| **Click-to-Call / Instant Callback en la Thank-You Page** | Botón de 1 clic apenas el prospecto envía el formulario que dispara una llamada **entrante** directo al motor de distribución en tiempo real (Reto 2). El 70% de usuarios móviles usa *click-to-call*. | **Muy Alto** | **Cero espera regulatoria de 10DLC** y elimina el riesgo de bloqueo Spam de llamadas salientes. |
| **SMS Pre-Llamada Contextual (A2P 10DLC)** | Aviso previo solo a móviles validados (`+61%` relativo en estudio aleatorizado *PLOS ONE* de 9,000 números; `+62%` en *split test* de *RumbleUp*). | **Muy Alto** | **1)** A2P 10DLC tiene >40% de rechazo inicial y tarda 5–15 días hábiles (hasta 4–6 semanas si se rechaza). **2)** Prohibidos acortadores públicos (`bit.ly`, `tinyurl` → Error Twilio `30963`). Usar texto conversacional sin links sospechosos o dominio propio verificado. |
| **Line Type Lookup + DNC Scrubbing Pre-Entrega** | Identificar móvil vs. fijo/VoIP y depurar listas *National/State DNC* antes de cualquier toque. | **Alto (Higiene)** | Omitirlo dispara errores `30006` (SMS a fijo) que suspenden la campaña 10DLC y expone a multas TCPA (\$500–\$1,500/infracción). |
| **Pacing de DIDs + Free Caller Registry + Monitoreo Spam** | Mantener `< 100 llamadas/día/DID`, registrar gratis en *Free Caller Registry*, monitorear reputación y aplicar *cool-down* cuando cae el ASR. | **Alto** | Evitar **snowshoeing** (rotar docenas de DIDs sin control es detectado y penalizado por carriers). La cuarentena automática requiere DIDs gestionados por la plataforma. |
| **Branded Calling Selectivo (CNAM / RCD)** | Mostrar nombre y logo verificado (First Orion INFORM / Hiya Connect) **solo en el primer intento (`< 5 min`)** o en leads de alto valor. Un caso de seguros online subió **+30% en pólizas vendidas en 30 días** (*First Orion*). | **Medio–Alto** | Costo elevado (\$0.02–\$0.12/llamada) si se aplica a todos los reintentos; reservarlo para el primer intento o verticales de alto margen (Medicare/Life). |
| **STIR/SHAKEN (Attestation A) + Ventanas Horarias** | Firma criptográfica en carriers Tier-1 y bloqueo automático fuera de **8:00 AM – 9:00 PM hora local** del prospecto (reglas TCPA y mini-TCPA estatales como Florida). | **Medio** | Requiere vetting KYC empresarial y propiedad legítima del DID. |

---

## 4. Propuesta de Solución: Producto **"Connect Shield"**

Módulo SaaS comercializable en tres capas progresivas:
1. **Capa 1 — Instant Inbound & Hygiene (Semana 1–2, sin esperar 10DLC):** *Line Type Lookup* + *DNC Scrub* + botón **Click-to-Call / Instant Callback** en la *Thank-You Page* conectado al motor de distribución en tiempo real (Reto 2).
2. **Capa 2 — Pre-Call Conversational SMS (Semanas 2–6, iniciando registro A2P 10DLC en Día 1):** SMS de preaviso solo a móviles con opt-in verificado, sin acortadores prohibidos: *"Hola [Nombre], soy [Agente] de [Marca]. Recibimos tu solicitud de seguro; te llamaremos en 2 min desde (XXX) XXX-XXXX. Responde HORA para agendar o STOP para cancelar."*
3. **Capa 3 — DID Health & Selective Branded Calling:** Registro en *Free Caller Registry* (\$0), monitor de reputación con alertas tempranas (y cuarentena automática en pools gestionados con *pacing* `< 100/día/DID`) + *Branded Calling* selectivo en el primer intento.

```mermaid
flowchart LR
  Lead["Funnel Lead + TCPA PEWC"] --> Guard["Line Lookup (Mobile/Landline) + DNC + Timezone 8am-9pm"]
  Guard --> TY["Thank-You Page: Click-to-Call 1 Clic -> Motor Reto 2"]
  Guard -- "Solo Móvil + Opt-in" --> SMS["A2P 10DLC Pre-Call SMS (Sin acortadores)"]
  Guard -- "Fijo / Sin SMS" --> Voice["Marcación con STIR/SHAKEN A + Branded Calling 1er toque"]
  SMS --> Voice
  DIDMon["DID Health Monitor (<100/día/DID)"] --> Carriers["Hiya / First Orion / Free Caller Registry"]
  TY --> Telemetry[(Analytics & A/B Store)]
  SMS --> Telemetry
  Voice --> Telemetry
```

---

## 5. Proveedores, Servicios y Costos (Orden de Magnitud)

| Capacidad | Proveedores | Costo Estimado | Notas |
| :--- | :--- | :--- | :--- |
| **Voz, SMS A2P 10DLC y STIR/SHAKEN A** | **Twilio** o **Telnyx** | SMS: **\$0.004–\$0.008** (+ carrier fees ~\$0.003)<br>DID local: **\$1.00–\$1.15/mes**<br>Voz: **\$0.007–\$0.014/min**<br>A2P 10DLC: **\$20–\$75** setup + **\$4–\$15/mes** | Iniciar registro 10DLC en Día 1; rechazo inicial >40% si el formulario opt-in no cumple requisitos TCR. |
| **Line Type / HLR Lookup** | **Twilio Lookup v2** / **Telnyx** | **\$0.005–\$0.01 / consulta** | Obligatorio 1 vez por lead para bloquear SMS hacia landlines. |
| **Reputación DID & Branded Calling** | **Free Caller Registry** + **Hiya / First Orion / Numeracle** | Free Caller Registry: **\$0**<br>Monitoreo DID: **\$0.50–\$2.00/DID/mes**<br>Branded Calling: **\$0.02–\$0.12/llamada** | Usar Branded Calling selectivamente en el 1er intento (`< 5 min`) para proteger ROI. |
| **Cumplimiento TCPA & DNC** | **TrustedForm / Jornaya** + **DNC.com / PossibleNOW** | Certificado PEWC: **\$0.05–\$0.15/lead**<br>DNC Scrub: **\$200–\$600/mes** | Mitiga exposición legal TCPA (\$500–\$1,500 por infracción). |

---

## 6. Métricas de Éxito y Guardrails (Evitar Falsos Positivos)

| Categoría | Métrica | Fórmula y Fuente de Datos | Umbral Saludable / Acción |
| :--- | :--- | :--- | :--- |
| **Principal (North Star)** | **Tasa de Contacto Efectivo Humana** | `(Llamadas con humano >= 30s excluyendo buzones por AMD + disposición CRM) / (Leads asignados) × 100` | Meta: **+30% relativo** (ej. de `18.0%` a `23.4%`). Excluir AMD evita que buzones de 30s inflen la métrica. |
| **Velocidad** | **Speed-to-First-Touch (p50 / p95)** | `ts(1er toque SMS/Web/Voz) - ts(lead creado)` | `< 60s` para toque automatizado y `< 3 min` para voz. |
| **Inbound** | **Tasa de Click-to-Call / Callback** | `(Llamadas entrantes desde Thank-You Page o SMS) / (Leads válidos) × 100` | Mide conversión directa al motor en tiempo real (Reto 2). |
| **Guardrail SMS** | **Tasa de Opt-Out (`STOP`)** | `(Respuestas STOP) / (SMS entregados) × 100` | Saludable **`< 1%`**; si supera **`3%`**, los carriers suspenden la campaña 10DLC. |
| **Guardrail SMS** | **Tasa de Entrega SMS (*Delivery Rate*)** | `(SMS entregados) / (SMS enviados) × 100` | Mantener **`>= 97%`**; caídas indican filtrado o falta de *Line Lookup*. |
| **Guardrail Voz** | **Tasa de Llamadas Cortas y Abandono** | `% llamadas < 10s` y `% abandonos sin agente tras conectar` | Abandono **`< 3%`** (límite legal *safe harbor* TSR); picos disparan filtros Spam. |
| **Reputación** | **% DIDs Marcados + Volumen/DID** | `(DIDs con flag Spam / DIDs activos)` + llamadas/día/DID | Mantener **`< 100 llamadas/día/DID`** y pausar/enfriar si cae el ASR. |
| **Negocio / ROI** | **Costo por Conversación Efectiva (CPCL)** | `(Costo leads + Lookup + SMS + Telefonía) / Contactos efectivos` | Valida que el gasto incremental reduzca el costo por póliza vendida. |

---

## 7. Plan de Implementación Priorizado

- **Fase 1 (Semanas 1–2 — Cero bloqueo regulatorio):** Instrumentación de línea base con AMD, *Line Type Lookup* + *DNC Scrub*, **Click-to-Call en la Thank-You Page** conectado al motor del Reto 2, registro gratuito en *Free Caller Registry* y **radicación en Día 1 del registro A2P 10DLC**.
- **Fase 2 (Semanas 3–6 — Piloto A/B sin contaminación):** Una vez aprobado A2P 10DLC, activar SMS pre-llamada solo a móviles con **experimento 50/50 aleatorizado por pools de DIDs aislados** (nunca compartir el mismo DID entre control y tratamiento para evitar contaminación de reportes Spam) y monitor de reputación/alertas `< 100 llamadas/día/DID`.
- **Fase 3 (Semanas 7–12 — Escala y Branded Calling):** Escalar al 100% los flujos ganadores, habilitar **Branded Calling selectivo** en el primer intento (`< 5 min`) para verticales de alto margen y optimización de ventanas horarias locales.

---

## 8. Pregunta Final: Plan de Acción para Lograr +30% de Contactabilidad

> **Pregunta:** *Si mañana te damos la responsabilidad de mejorar la contactabilidad de nuestra plataforma en un 30%, ¿qué desarrollarías primero, cómo lo implementarías, qué medirías y por qué?*

### Línea base contra la que mediría el +30%
Mediría el **+30% relativo** sobre la **Tasa de Contacto Efectivo Humana** (porcentaje de leads únicos asignados que logran una conversación bidireccional con un humano de **≥ 30 segundos, excluyendo buzones de voz mediante AMD y validado con disposición de CRM**, dentro de las primeras 72 horas), comparada contra el **promedio móvil de los últimos 30 días** segmentado por vertical y campaña.
- *Ejemplo calibrado:* si la línea base actual es **18.0%** (rango realista de 15%–25% en leads de seguros con consentimiento), la meta es alcanzar **23.4%** (+5.4 puntos porcentuales), validada mediante un **experimento A/B aleatorizado por pools de DIDs aislados** (piloto 50/50 para evitar que reportes de Spam del grupo control contaminen los números del grupo tratado).

### ¿Qué desarrollaría primero y por qué?
Priorizaría tres piezas en paralelo diseñadas para generar impacto inmediato **sin quedar bloqueados por la burocracia de operadoras** y atacando el 86% de rechazo a números desconocidos:

1. **Click-to-Call / Instant Callback en la Thank-You Page + Capa de Higiene (Semanas 1–2):**
   - Apenas el prospecto envía el formulario, validamos en `< 1s` su teléfono (*Line Type Lookup* + *DNC scrub* + ventana TCPA 8am–9pm) y le mostramos en pantalla un botón de 1 clic **"Hablar ahora con un asesor"** conectado directo a nuestro motor de distribución en tiempo real (Reto 2).
   - **Por qué primero:** captura intención máxima sin esperar aprobación 10DLC, evita filtros Spam al invertir el flujo de saliente a **entrante**, y está 100% bajo control de la plataforma.
2. **SMS Pre-Llamada Contextual A2P 10DLC (Registro desde Día 1, despliegue en cuanto se apruebe):**
   - Dado que A2P 10DLC tiene >40% de rechazo inicial y demora 5–15 días hábiles (hasta 4–6 semanas si requiere correcciones), radicamos la marca/campaña el **Día 1**. Solo enviamos SMS a **móviles validados** (nunca a fijos para evitar errores `30006`) y **sin acortadores prohibidos** (`bit.ly` dispara Error `30963`), anunciando quién llama y desde qué número.
3. **Monitor de Reputación de DIDs y Reglas Anti-Snowshoeing:**
   - Registro gratuito en *Free Caller Registry*, alertas tempranas de *Spam Likely* y regla estricta de **`< 100 llamadas/día/DID`** con períodos de enfriamiento (reconociendo que la cuarentena automática solo aplica si la plataforma gestiona los DIDs vía subcuentas CPaaS).

### ¿Qué mediría para decidir si escalar o pivotar?
- **Métrica primaria:** *Tasa de Contacto Efectivo Humana (≥ 30s sin AMD)* del grupo tratamiento vs. control (significancia p < 0.05).
- **Métricas de embudo:** *Speed-to-First-Touch* (`< 60s` automatizado, `< 3 min` voz) y tasa de *Click-to-Call* entrante.
- **Guardrails obligatorios:** Tasa de `STOP` SMS **`< 1%`** (techo crítico `3%`), entrega SMS **`>= 97%`**, abandono de voz **`< 3%`** (TSR *safe harbor*), tasa de llamadas cortas `< 10s` y **Costo por Conversación Efectiva (CPCL)**. Si el piloto confirma ganancia neta sin degradar guardrails, escalamos e incorporamos *Branded Calling* selectivo en el primer intento para consolidar y superar el +30%.
