# How it works

```
inventory.json ──▶ normalize ──▶ graph (spartanatlas.graph/v1) ──▶ Archify diagram input ──▶ Archify render ──▶ diagram.html
(Azure discovery    (src/providers/   (src/graph/)                    (src/render/archify-ir.mjs)   + official icons
 or a fixture)       azure/)
```

- **Discovery** (`discovery/azure/`) only talks to Azure. It knows nothing about graphs or diagrams.
- **The graph** ([docs/graph-format.md](graph-format.md)) has stable scoped IDs, types, display names, directed links, and evidence for each link: the field, its JSON pointer and its line in the inventory.
- **Rendering** uses the official [Archify](https://github.com/tt-a1i/archify) renderer. SpartanAtlas validates the diagram input with Archify before rendering, adds icons and a few viewer adjustments (`src/render/viewer.mjs`, [ADR 0004](decisions/0004-viewer-adjustments.md)), then runs Archify's output check.

## Privacy

SpartanAtlas runs on your machine. Discovery contacts only Microsoft Entra ID (to sign in) and Azure Resource Manager (to query Azure Resource Graph). Inventories and diagrams stay where you write them. Discovery turns off Az PowerShell data collection for its own process. AI features are not part of SpartanAtlas. If they are added, they will be off unless you turn them on, and the documentation will say what data would leave your machine.
