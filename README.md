# ENDURANCE

si lees esto eres gay - subire el instalador listo en 24 hrs

Aplicación de escritorio gratuita, de código abierto (`GPL-3.0`) y multiplataforma (Windows, Linux y macOS) para jugadores y gremios de **Albion Online**.

Repositorio oficial: [https://github.com/giomarhuacho150/Pandora](https://github.com/giomarhuacho150/Pandora)

## Los 4 pilares de Pandora

- **Inicio**: Perfil verificado de tu personaje en América, Europa o Asia, estadísticas de fama PvP/PvE, armas más usadas y seguimiento de sesión en vivo (mazmorras, cofres, bolsas de botín y objetos destacados).
- **CombatLoot**: Pantalla unificada de contenido para revisar al instante quién looteó, qué depositó en el cofre y qué falta por devolver (con filtro automático por hora UTC para ignorar registros de días anteriores), junto con el asistente paso a paso **Repartir Loot** y tarjeta lista para capturar y enviar a Discord.
- **Mercado**: **Buscador** de precios en tiempo real entre ciudades reales y Mercado Negro con comparación de márgenes e histórico, además de **Marketplace** para anuncios de compra y venta directa entre jugadores.
- **Regears**: Revisión rápida de muertes de gremio en ventanas horarias UTC, detección automática de rol, alerta de posibles gankeos frente a CTA y control de estado de cada regear.

> **Juego limpio y cumplimiento con Albion Online**: Pandora no usa overlays sobre el juego, no lee memoria, no automatiza acciones y funciona únicamente con registros públicos y copiados manualmente por el usuario.

## Desarrollo local

```bash
pnpm install
pnpm tauri dev
```

### Verificación

```bash
pnpm exec tsc --noEmit
pnpm run build
cargo test --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

## Licencia

Distribuido bajo licencia **GNU General Public License v3.0 (GPL-3.0)**. Consulta el archivo [LICENSE](LICENSE) para más detalles.
