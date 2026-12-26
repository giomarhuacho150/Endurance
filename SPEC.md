# WhiteLedger — Especificación Maestra de Diseño (SPEC)

> **Licencia**: GNU General Public License v3.0 (`GPL-3.0`)  
> **Identificador de aplicación**: `dev.whiteledger.app`  
> **Stack**: Rust + Tauri v2 + React + TypeScript + Vite + Tailwind CSS + SQLite (`rusqlite` bundled)  
> **Plataformas objetivo**: Windows, Linux y macOS (compilación nativa multiplataforma)

---

## 1. Visión y Principios Rectores

**WhiteLedger** es una herramienta *companion* de código abierto, multiplataforma y **Offline-First** orientada a oficiales, economistas, *callers* y jugadores de gremios en **Albion Online**.

Sus pilares de diseño son:

1. **Offline-First en SQLite**: Toda la información operativa del gremio (perfiles, sesiones de auditoría, ítems auditados, cálculos de *splits*, revisiones de *regears* y caché de precios) se almacena localmente en una única base de datos SQLite embebida (`rusqlite` compilado con `bundled`, sin dependencias externas del sistema operativo).
2. **Determinismo financiero en enteros (`i64`)**: Todo cálculo económico (descuentos de pestaña, gastos previos, impuesto de gremio, pagos fijos a scouts, reparto proporcional por minutos jugados y multas) opera exclusivamente con aritmética entera (`i64` / `i128` intermedio y puntos básicos `bps`, donde `10_000 bps = 100.00%`). Nunca se utiliza coma flotante para repartir plata; se preserva el invariante exacto de conservación de plata al último entero.
3. **Cero telemetría y soberanía de datos**: No requiere servidores propios, cuentas en la nube ni suscripciones. Los perfiles de gremio y reportes se importan y exportan en formatos abiertos (`JSON`, `CSV`, `Markdown` para Discord).
4. **Internacionalización nativa (ES / EN)**: Tanto los *parsers* de logs de cofre como la interfaz de usuario y las plantillas de Discord/CSV soportan español e inglés de forma nativa desde v0.1.

---

## 2. Cumplimiento Estricto Anti-Ban (Sandbox Interactive / Albion Online ToS)

WhiteLedger está diseñado para cumplir estrictamente con los Términos de Servicio y las directrices públicas de Sandbox Interactive (SBI):

- **Cero lectura o escritura de memoria**: La aplicación nunca accede a la memoria del proceso de Albion Online (`ReadProcessMemory`, `/proc/pid/mem`, etc.).
- **Cero inyección y cero overlays**: No inyecta DLLs, no engancha APIs gráficas (DirectX/OpenGL/Vulkan/Metal) y no superpone ventanas/overlays sobre el cliente del juego.
- **Cero automatización de entrada**: No envía pulsaciones de teclado, clics de ratón, macros ni automatiza acciones dentro del juego.
- **Interacción 100% explícita en Fase 1 y Fase 2**:
  - Entrada manual del usuario mediante portapapeles (`Ctrl+V` del botón nativo *Copiar* del registro de cofre de Albion), listas de miembros o importación de archivos `CSV`/`JSON`.
  - Consultas de solo lectura a APIs públicas oficiales o comunitarias con caché local respetuosa (API pública de Killboard de Albion Online y Albion Online Data Project).
- **Aislamiento de Fase 3 (futura)**: En Fase 1 y Fase 2 **no existe ningún código de captura de paquetes de red**. Cualquier módulo futuro de telemetría pasiva de combate (Fase 3) será estrictamente opt-in, aislado en su propio *crate*/módulo y sujeto al cumplimiento vigente de las políticas de SBI.

---

## 3. Política Anti-RMT (Real Money Trading)

WhiteLedger es una herramienta de contabilidad interna de gremio **estrictamente in-game** y se opone frontalmente al RMT:

- Gestiona únicamente divisas e ítems virtuales dentro de Albion Online (plata in-game y equipamiento virtual).
- **No integra** pasarelas de pago, cotizaciones de dinero fiduciario o criptomonedas, ni mecanismos de intercambio externo.
- Fomenta la transparencia interna del gremio mediante auditorías verificables de cofres (*Anti-Ratas*) y registros deterministas de *splits* y *regears*, reduciendo el fraude interno y los abusos administrativos.

---

## 4. Arquitectura Modular

El backend en Rust (`src-tauri/src/`) está organizado desde el día 1 en cuatro dominios independientes con fronteras claras, fácilmente testeables sin levantar el entorno gráfico de Tauri:

```text
src-tauri/src/
├── main.rs                 # Punto de entrada binario
├── lib.rs                  # Inicialización de Tauri, estado compartido y comandos IPC
├── core/                   # Dominio transversal
│   ├── config.rs           # Configuración local persistida (idioma, servidor, TTL caché)
│   ├── guild_profile.rs    # Perfil de gremio (reglas económicas, regears, roster, import/export JSON)
│   └── i18n.rs             # Etiquetas y traducciones ES/EN para reportes y errores
├── storage/                # Capa de persistencia Offline-First
│   ├── migrations.rs       # Migraciones versionadas e idempotentes en SQLite
│   └── db.rs               # Repositorio SQLite (rusqlite bundled, WAL + foreign_keys)
├── economy/                # Motor económico y de auditoría
│   ├── chest_parser.rs     # Parser tolerante de Chest Logs (ES/EN), miembros y AO Loot Logger / CSV
│   ├── audit_engine.rs     # Motor Anti-Ratas (deposited/lost_on_death/resolved/missing) + fusión multi-caller
│   ├── split_engine.rs     # Calculadora determinista i64 (perfiles, -20%, gastos, impuesto, scouts, minutos, multas)
│   └── discord_fmt.rs      # Plantillas copiables para Discord y exportación CSV/JSON
└── api/                    # Clientes HTTP asíncronos (reqwest + rustls-tls)
    ├── aodp.rs             # Precios multi-ciudad (NA/EU/Asia + Black Market) con caché SQLite y fallback offline
    └── killboard.rs        # API pública de Killboard (filtro gremio, UTC, alerta de ayudas y clasificación por rol)
```

El frontend (`src/`) implementa una arquitectura SPA ligera en React + TypeScript + Tailwind CSS comunicándose con Rust mediante comandos tipados de Tauri v2 (`src/lib/tauri.ts`):

- **Auditor & Splits**: flujo continuo desde `Ctrl+V` del Chest Log + importación de logs multi-caller → tabla Anti-Ratas interactiva → calculadora de Split determinista → copiado a Discord y exportación CSV/JSON.
- **Mercado Multi-Ciudad**: buscador bilingüe y por `Item ID` con comparativa instantánea entre ciudades reales, Caerleon, Brecilien y Black Market, mostrando frescura de caché.
- **Regears (CTA)**: filtro por gremio y ventana horaria UTC, umbral de ayudas configurable para distinguir *gankeo* vs. CTA/ZvZ, detección automática de rol por equipamiento y *checklist* local de aprobación/pago en SQLite.
- **Ajustes & Perfil de Gremio**: selector de servidor (América / Europa / Asia), idioma (ES/EN), edición de reglas de economía y regears, e importación/exportación JSON del perfil del gremio.

---

## 5. Modelo de Datos SQLite (Fase 1)

| Tabla | Propósito |
|---|---|
| `schema_migrations` | Control de versiones de migraciones aplicadas. |
| `app_settings` | Clave-valor para configuración local (idioma, servidor activo, TTL de caché). |
| `guild_profiles` | Perfiles de gremio (ID de Killboard, servidor, reglas de splits/regears, roster JSON). |
| `audit_sessions` | Sesiones guardadas de auditoría de cofres y logs brutos de entrada. |
| `audit_items` | Detalle por jugador/ítem auditado (`deposited`, `lost_on_death`, `resolved`, `missing`, origen de caller). |
| `split_records` | Historial inmutable de splits calculados con parámetros, resultado `i64` y salida Discord. |
| `regear_reviews` | Checklist local de muertes de Killboard (`pending`, `approved`, `rejected`, `paid`), alerta de ayudas y rol detectado. |
| `price_cache` | Caché local multi-servidor/multi-ciudad de precios AODP con marca temporal para operación offline. |

---

## 6. Reglas Deterministas del Motor de Splits (`i64`)

Para cualquier cálculo de split se cumple el **Invariante de Conservación de Plata**:

$$\text{BrutoEfectivo} = \text{GastosPrevios} + \text{TotalGremio} + \sum_{i} \text{PagoNeto}_i$$

1. **Valoración**:
   - *Descuento de pestaña*: $\text{BrutoEfectivo} = \lfloor \text{ValorEstimado} \times (10000 - \text{descuento\_bps}) / 10000 \rfloor$ (por defecto `2000 bps` = `-20%`).
   - *Precio cerrado manual*: $\text{BrutoEfectivo} = \text{PrecioCerrado}$.
2. **Gastos previos**: se restan reparaciones, mapas, consumibles u otros gastos reembolsables antes del impuesto de gremio.
3. **Impuesto de gremio**: se calcula en puntos básicos sobre el subtotal tras gastos (o bruto si el perfil lo configura).
4. **Pagos fijos (Scouts / roles fijos)**: se reservan primero del fondo neto; si el fondo no cubre los pagos fijos se devuelve un error explícito en lugar de generar saldos negativos silenciosos.
5. **Reparto proporcional por rol y minutos**: para cada participante ponderado, $\text{unidades}_i = \text{peso\_bps}_i \times \text{minutos}_i$. El pago base es $\lfloor \text{FondoPonderado} \times \text{unidades}_i / \sum \text{unidades} \rfloor$.
6. **Multas individuales**:
   - Destino `GuildFund`: la multa deducida (hasta el pago bruto del jugador; cualquier exceso se registra como deuda pendiente) pasa al fondo del gremio.
   - Destino `RedistributeToParty`: la multa recaudada se redistribuye proporcionalmente entre los participantes elegibles sin multa.
7. **Residuo de redondeo**: los pocos enteros residuales (`0..N-1` de plata) quedan trazados explícitamente en `rounding_remainder_silver` hacia el fondo del gremio, garantizando que dos jugadores con igual rol y minutos reciban siempre la misma cantidad exacta.

---

## 7. Roadmap por Fases

### Fase 1 — v0.1 (Actual): Fundamentos Económicos, Auditoría y Regears Offline-First
- [x] Arquitectura modular Rust + Tauri v2 + React + TypeScript + Tailwind CSS + SQLite bundled.
- [x] Parser tolerante de Chest Logs (`Ctrl+V` ES/EN), lista de miembros e importador puente (AO Loot Logger / CSV).
- [x] Motor Anti-Ratas con fusión multi-caller (`deposited`, `lost_on_death`, `resolved`, `missing`).
- [x] Calculadora determinista de splits en `i64` (perfiles WB, Ava, Gankeo, Rastreo, Estática, ZvZ; `-20%` o precio cerrado; gastos; impuesto; scouts con pago fijo; minutos jugados; multas con destino configurable).
- [x] Plantillas copiables para Discord y exportación CSV/JSON.
- [x] Cliente async AODP multi-ciudad (América, Europa, Asia + Black Market) con caché SQLite.
- [x] Cliente async Killboard pública con filtro por gremio, ventana UTC, umbral de ayudas y clasificación por rol + checklist local de regears.
- [x] Perfiles de gremio importables/exportables en JSON e interfaz bilingüe ES/EN.
- [x] CI y Release pipelines en GitHub Actions para Windows, Linux y macOS.
- **Restricción estricta**: Cero overlays, cero lectura de memoria, cero código de captura de red.

### Fase 2 — v0.2: Libro Mayor de Gremio (Guild Ledger) y Automatización de Regears
- Libro mayor acumulativo por jugador (saldos pendientes de cobro/pago, abonos parciales, multas diferidas y conciliación bancaria del gremio).
- Valoración automática por lote de cofres e ítems faltantes contra la caché AODP.
- Plantillas de *builds* aprobadas por rol para validación automática de IP, tier y piezas permitidas en Regears CTA.
- Historial comparativo de sesiones, reportes semanales para liderazgo y respaldos cifrados/exportables de SQLite.

### Fase 3 — v0.3+: Telemetría Pasiva de Combate (Opt-In y Aislada)
- Módulo independiente y opcional de escucha pasiva de eventos de red (sin lectura de memoria, sin overlays sobre el juego y estrictamente alineado con las directrices vigentes de SBI).
- Medidor de combate (*Damage / Healing / Tanking / Interrupts*) por encuentro con exportación de resúmenes post-CTA.
- Integración directa de eventos de botín pasivos hacia el motor Anti-Ratas de Fase 1 sin depender de herramientas externas.
