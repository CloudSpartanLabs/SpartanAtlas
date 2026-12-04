# Graph format: `spartanatlas.graph/v1`

Every provider adapter produces this graph and every renderer consumes it. The graph has no Azure-specific fields and no rendering fields. `schemas/spartanatlas-graph.schema.json` documents the shape for other tools. SpartanAtlas itself validates graphs with `src/graph/graph.mjs` (used by `render` and `validate`), which also checks what a schema cannot express, such as whether every link endpoint exists. The code does not load the schema file.

```bash
node bin/spartanatlas.mjs graph examples/azure-vm-subnet/inventory.json --out out/sample.graph.json
node bin/spartanatlas.mjs validate out/sample.graph.json
```

## Nodes

| Field | Meaning |
|---|---|
| `id` | Stable scoped ID, `<provider>:<native id>`. Azure IDs are lower-cased because Azure resource IDs are case-insensitive. Example: `azure:/subscriptions/0000.../resourcegroups/rg-atlas-demo/providers/microsoft.compute/virtualmachines/vm-web-01` |
| `provider` | `azure` today |
| `type`, `typeLabel` | Provider type and readable label, for example `microsoft.network/networkinterfaces` and "Network interface" |
| `category` | Provider-neutral category: compute, network, security, storage, identity, data, integration, management or other |
| `name` | Display name |
| `status` | `resolved`, or `unresolved` when a field references a resource that is not in the inventory. A reference that is not an Azure resource ID becomes an unresolved node labelled "Unrecognized reference". |
| `scope` | `account` (Azure subscription), `group` (resource group) and `region` |
| `evidence` | Where the node came from in the inventory |

## Edges

Edges are directed. Each edge has a `kind`, a `derivation` and at least one evidence entry.

| `derivation` | Meaning | Diagram |
|---|---|---|
| `reference` | A field on one record names the other resource | Solid arrow labelled with the field |
| `inferred` | Nothing names the link directly. `reason` says how it was derived | Dashed arrow labelled "inferred from resource ID" |

An edge to an `unresolved` node is drawn dashed and labelled with the field and "(unresolved)".

Each evidence entry records:

- `source`: the inventory, from `sources[]`
- `record`: the node whose record holds the field
- `field`: the path inside that record, such as `properties.ipConfigurations[0].properties.subnet.id`
- `pointer` and `line`: where the field is in the inventory file
- `value`: the referenced ID

When two fields support the same link, both are kept. In the sample, the VM's `properties.networkProfile.networkInterfaces[0].id` and the network interface's `properties.virtualMachine.id` both support the VM to network interface link.

## Groups

A group, such as an Azure resource group, lists its members. Sharing a group never creates an edge.

## Azure rules

`src/providers/azure/normalize.mjs`:

| Link | Field |
|---|---|
| Virtual machine to network interface | VM `properties.networkProfile.networkInterfaces[*].id`, and the interface's `properties.virtualMachine.id` |
| Network interface to subnet | `properties.ipConfigurations[*].properties.subnet.id` |
| Network interface to network security group | `properties.networkSecurityGroup.id` |
| Network interface to public IP address | `properties.ipConfigurations[*].properties.publicIPAddress.id` (no fixture yet) |
| Subnet to network security group | `properties.networkSecurityGroup.id` on the subnet (no fixture yet) |
| Virtual machine to managed disk | `properties.storageProfile.osDisk.managedDisk.id` and `dataDisks[*].managedDisk.id` (no fixture yet) |
| Virtual network contains subnet | `properties.subnets[*].id` on the virtual network |
| Child resource to parent, such as a VM extension | Inferred from the resource ID path when no field names the parent |
