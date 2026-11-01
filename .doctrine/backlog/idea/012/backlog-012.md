# IDE-012: Audit pi-durable capabilities used by Malebolge

<!-- Backlog item body — context, detail, links. The structured, queried fields
     live in the sister `backlog-NNN.toml`; this prose is free-form and is never
     structurally parsed (the storage rule). -->

Survey pi-durable capabilities against how Malebolge exposes and uses them:
submission modes and lifecycle, inbox visibility, durable metadata, events,
extension seams and other relevant features. Distinguish deliberate policy
from accidental omission and recommend improvements without assuming every
upstream capability belongs in the product. Use the findings to decide whether
a standing project standard about explicit capability choices is warranted.
