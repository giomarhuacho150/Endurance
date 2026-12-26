# WhiteLedger

Companion open source (`GPL-3.0`), multiplataforma (Windows, Linux y macOS) y **Offline-First** para **Albion Online**, construido con **Rust + Tauri v2 + React + TypeScript + Tailwind CSS + SQLite (`rusqlite` bundled)**.

Consulta la especificación maestra completa en [SPEC.md](SPEC.md).

## Alcance de Fase 1 (v0.1)

- **Auditor & Splits**:
  - Pegado directo (`Ctrl+V`) de Chest Logs de Albion (formatos ES y EN) e importación puente de logs externos (AO Loot Logger / CSV) con fusión multi-caller.
  - Motor **Anti-Ratas** con estados `deposited`, `lost_on_death`, `resolved`, `missing` y detección de retiros netos sospechosos.
  - Calculadora determinista de splits en enteros `i64` (perfiles WB, Ava, Gankeo, Rastreo, Estática, ZvZ; descuento `-20%` o precio cerrado manual; gastos previos; impuesto de gremio; scouts con pago fijo; reparto proporcional por minutos jugados; multas individuales hacia Fondo de Gremio o redistribución al grupo).
  - Plantillas copiables para Discord y exportación CSV/JSON.
- **Mercado Multi-Ciudad**:
  - Cliente async para **Albion Online Data Project (AODP)** en América, Europa y Asia + Black Market con caché local en SQLite y respaldo offline.
- **Regears (CTA)**:
  - Cliente async para la API pública de **Killboard** con filtro por gremio, ventana horaria UTC, umbral de ayudas para alertar gankeo vs. CTA, clasificación automática de rol y checklist local en SQLite.
- **Ajustes & Perfil de Gremio**:
  - Gestión de perfiles de gremio importables/exportables en JSON e interfaz bilingüe ES/EN.

> **Cumplimiento estricto Anti-Ban SBI y Anti-RMT**: WhiteLedger v0.1 no usa overlays, no lee memoria del juego, no automatiza inputs y no contiene código de captura de red.

## Desarrollo local

```bash
pnpm install
pnpm tauri dev
```

### Verificación

```bash
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
pnpm exec tsc --noEmit
pnpm run build
```
