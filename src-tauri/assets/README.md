# Catálogo de recetas sin conexión

El archivo `recipes.json.gz` contiene datos numéricos e identificadores T4–T8 extraídos de [ao-bin-dumps/items.json](https://github.com/ao-data/ao-bin-dumps/blob/master/items.json) el 30 de diciembre de 2026. La aplicación usa el mismo lector para las actualizaciones en línea. El SHA-256 del JSON original es `9b6346d1ed5cc9be2dde9af54cb47ade1d94dd9efeaafb099cdf38e5a185b956`.

Para regenerarlo, guarda el JSON localmente y ejecuta desde la raíz del proyecto

```sh
ENDURANCE_ITEMS_JSON=/ruta/items.json cargo test --offline --manifest-path src-tauri/Cargo.toml rebuild_embedded_recipes -- --ignored --nocapture
```

La prueba de mantenimiento escribe únicamente el catálogo comprimido y requiere una ruta explícita.
