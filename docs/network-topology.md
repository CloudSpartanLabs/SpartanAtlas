# Network topology

The network topology page shows how the networks in an inventory are configured: what is in each virtual network, how the networks are joined, what filters and routes are written on them, and how they connect to other subscriptions and to sites outside Azure.

```bash
node bin/spartanatlas.mjs report inventory.json --type network --out out/network.pdf    # add --html-only for the page alone
node bin/spartanatlas.mjs render inventory.json --out out/site/index.html               # writes index.network.html beside the diagrams
```

## Configured is not reachable

Everything on the page is read from configuration, and the page says so at the top. A configured route, rule, peering or connection does not prove that traffic can flow or that access is effective. SpartanAtlas does not read effective routes, effective security rules, firewall policy rules or the state of the far side of a link, and it tests nothing. A status such as `Connected` is the value Azure reported on the record when the inventory was read.

Three kinds of statement appear, and they are worded differently:

| Statement | Wording on the page | Example |
|---|---|---|
| Stated by a field | Plain | A subnet names its route table |
| Derived or inferred | "inferred", with the reason | A route's next hop address is the private IP of exactly one resource |
| Not read or not in the inventory | "not recorded", "not read", "not in inventory" | A security group whose rules were not exported |

Missing data is never shown as zero or as "No".

## What the page shows

**Network summary.** One row per virtual network: address space, subnets, peered networks, private endpoints, gateways and firewalls, notes (looks like a hub, peerings that are not connected, peerings to another subscription), resource group and subscription. With more than one network there is a search box above it.

**Networks and peerings.** A map of the networks and the peerings between them.

**Virtual networks.** One section per network, which folds. Inside:

- each subnet with its address prefix, security group, route table and NAT gateway, what is placed in it, and its delegations, service endpoints and private endpoint network policies;
- custom DNS servers and the DDoS protection plan;
- a fold with the peerings as configured (state, forwarded traffic, gateway transit, use of remote gateways, whether the other network is in another subscription, whether the other side states the peering too), the network interfaces with their private and public addresses, security group and application security groups, the security rules at subnet level and at interface level, the user-defined routes, and the private endpoints.

**Hub and spoke.** A network *looks like a hub* when it has two or more peerings and at least one sign that other networks send traffic through it. The evidence is listed: peerings that allow gateway transit, peered networks set to use its gateways, a VPN or ExpressRoute gateway or an Azure Firewall inside it, route tables on other networks' subnets whose next hop is an address in it. This is a description read from configuration, not a judgement. Virtual WAN hubs are listed as hubs by type.

**Network security groups and their rules.** Each group, what it is attached to, counts of its own rules by direction and action, and a mark on inbound rules that allow any source. Application security groups with their members and the groups whose rules name them. Only rules written on the group are listed.

**Route tables and user-defined routes.** Each route with its prefix, next hop type and next hop address. A next hop that is a virtual appliance is matched to a resource only when exactly one resource in the inventory has that private IP address. The match is inferred, at medium confidence.

**Private endpoints, Private Link services and private DNS.** Each private endpoint with its subnet, private IP, target, sub-resource, connection state and DNS zones. Private Link services with their load balancer front end. Private DNS zones, their virtual network links (auto-registration, state, other subscription), and A records when the inventory carries them.

**Load balancers, application gateways, Front Door and Traffic Manager.** Front ends, back-end pools with their members or targets, the listener count, and origins or endpoints as configured. A back end named by host name is matched to a resource only when exactly one resource has that host name.

**Firewalls, NAT gateways, Bastion and DDoS protection.** Azure Firewall with its SKU, policy, subnet or virtual hub, private IP and public IPs; NAT gateways with the subnets that use them; Bastion hosts; DDoS plans with the networks that name them.

**VPN, ExpressRoute and Virtual WAN (configured, not verified).** Virtual network gateways, connections with the status Azure reported, local network gateways, ExpressRoute circuits with provider and state, ExpressRoute gateways, Virtual WANs, virtual hubs with their connected networks, VPN gateways in hubs and VPN sites.

**Connectivity that crosses a subscription boundary.** Peerings, private endpoints, DNS zone links, hub connections and routes whose two ends are in different subscriptions, with the class of each link.

The existing sections stay as they were: gateways and connections, next hops, and public IP addresses.

## Large networks

With more than twelve networks every network section starts folded. The search box filters both the summary rows and the sections by name, address prefix, subnet name, resource group, subscription and region. When three or fewer networks match, their sections open. Printing opens every section and hides the box. The page is tested with 200 peered networks.

The search box is the only script on any report page. It reads the page and hides rows. It loads nothing and sends nothing, and the page's Content-Security-Policy allows exactly that script, by its SHA-256 hash, on this page only and only when the box is present. No other script and no inline event handler can run. A page with one network has no script.

## What the inventory must carry

The page is built from the same records as everything else. Some of what it shows is in tables that an Azure Resource Graph `resources` query does not return, and a section is simply absent when its records are:

| Shown | Needs |
|---|---|
| Security rules, routes, peerings, subnets, IP configurations | The `properties` of the network security group, route table, virtual network and network interface records |
| Private DNS A records | Record sets (`microsoft.network/privatednszones/a`), which are in the `dnsresources` table |
| DNS zone groups of a private endpoint | `microsoft.network/privateendpoints/privatednszonegroups` child records |
| Virtual hub connections | `microsoft.network/virtualhubs/hubvirtualnetworkconnections` child records |
| Front Door Standard/Premium origins | `microsoft.cdn/profiles/origingroups/origins` child records |

## Limits

- Effective routes and effective security rules are not read. System routes, BGP and gateway-propagated routes, the platform's default rules and Azure Virtual Network Manager rules are not shown.
- Firewall policy rule collection groups are not read: the page says which policy a firewall uses, not what the policy allows.
- Which load-balancing or routing rule sends traffic to which pool, and the health of a back end, are not read.
- A resource in a subscription outside the inventory is named and marked "not in inventory"; nothing is known about it.
- An address match (route next hop, DNS A record, back-end IP) is made only inside one inventory and only when it is unique. Overlapping address spaces in separate networks make it ambiguous, and then no link is made.
- The hub description relies on peering settings and placement. A hub built only from a third-party appliance with no peering flags and no route table in the inventory is not recognised.

The Azure property names behind every table are in [src/providers/azure/network.mjs](../src/providers/azure/network.mjs); the relationship rules are in [azure-coverage.md](azure-coverage.md).
