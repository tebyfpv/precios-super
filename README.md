# Precios Super

App para iPhone (web instalable, funciona sin conexión) que compara precios de
Día, Coto y Carrefour usando los datos oficiales SEPA / Precios Claros.

- `scripts/actualizar.py`: descarga el SEPA del día, filtra las cadenas en CABA y genera `app/data/precios.json`.
- `.github/workflows/actualizar.yml`: lo corre todos los días, guarda el historial en la rama `datos` y publica la app en GitHub Pages.
- `app/`: la app. Tu zona y tu lista se guardan solo en el teléfono.
