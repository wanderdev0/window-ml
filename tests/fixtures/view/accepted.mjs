// accepted.mjs — view templates the level-1 check accepts, each with a value of the shape it reads, the `requires` line
// and the `draws` outline it compiles to. Shared by tests/view-grammar.test.mjs (the answers),
// tests/view-conformance.test.mjs (each one type-checks as TSX) and, from PR 2, the reference render.
//
// `type`, where given, is the TypeScript type of `data` for the conformance test; otherwise it is the value's `schema`
// shape (jsonShape). Give one where the template reads an optional key the value does not have.

/** The accepted fixtures: name, template, value, optional data type, and the expected requires and draws. */
export const ACCEPTED = [
    {
        name: "the spec's worked example, as a List",
        template: `({ data }) => (
  <Stack>
    <Text>West sales, region {data.region}</Text>
    <List>
      {data.items.map(item => (
        <Li key={item.sku}>{item.sku} {item.units} {item.price}</Li>
      ))}
    </List>
    <Text>As of {data.updated}</Text>
  </Stack>
)`,
        value: { region: "west", updated: "2026-12-01", items: [{ sku: "A-100", units: 412, price: 19.5 }, { sku: "B-7", units: 3, price: 2 }] },
        requires: "{ region: scalar, items: { sku: scalar, units: scalar, price: scalar }[], updated: scalar }",
        draws: "Stack[Text[lit, data.region]; List[Li per data.items: item.sku, lit, item.units, lit, item.price]; Text[lit, data.updated]]",
    },
    {
        name: "hotels: a Row per hotel with a photo, a link and a price",
        template: `({ data }) => (
  <Stack>
    {data.hotels.map((h, i) => (
      <Row key={i}>
        <Link href={h.photo}>Hotel photo</Link>
        <Stack>
          <Link href={h.url}>{h.name}</Link>
          <Text>{h.area}</Text>
          <Text>{h.price} per night, rated {h.rating} by {h.reviews} guests</Text>
        </Stack>
      </Row>
    ))}
  </Stack>
)`,
        value: { hotels: [{ name: "Casa Azul", area: "Alfama", price: 89, rating: 4.6, reviews: 312, url: "https://hotels.example/casa-azul", photo: "https://hotels.example/img/casa-azul.jpg" }] },
        requires: "{ hotels: { photo: url, url: url, name: scalar, area: scalar, price: scalar, rating: scalar, reviews: scalar }[] }",
        draws: "Stack[Row per data.hotels: [Link(h.photo)[lit]; Stack[Link(h.url)[h.name]; Text[h.area]; Text[h.price, lit, h.rating, lit, h.reviews, lit]]]]",
    },
    {
        name: "an optional chain",
        template: `({ data }) => <Text>Discount {data.discount?.amount}</Text>`,
        value: { discount: { amount: 5 } },
        type: "{ discount?: { amount: number } }",
        requires: "{ discount?: { amount: scalar } }",
        draws: "Text[lit, data.discount?.amount]",
    },
    {
        name: "an index and a string key",
        template: `({ data }) => <Row><Text>{data.items[0].sku}</Text><Text>{data.rows[1]["unit price"]}</Text></Row>`,
        value: { items: [{ sku: "A" }], rows: [{ "unit price": 1 }, { "unit price": 2 }] },
        requires: "{ items: { sku: scalar }[], rows: { \"unit price\": scalar }[] }",
        draws: "Row[Text[data.items[0].sku]; Text[data.rows[1][\"unit price\"]]]",
    },
    {
        name: "a nested map, each Stack iterating its own array",
        template: `({ data }) => (
  <Stack>
    {data.groups.map(g => (
      <Stack key={g.name}>
        <Text>{g.name}</Text>
        <List>{g.members.map((m, i) => <Li key={i}>{m}</Li>)}</List>
      </Stack>
    ))}
  </Stack>
)`,
        value: { groups: [{ name: "a", members: ["x", "y"] }] },
        requires: "{ groups: { name: scalar, members: scalar[] }[] }",
        draws: "Stack[Stack per data.groups: [Text[g.name]; List[Li per g.members: m]]]",
    },
    {
        name: "a fragment root, a comment, and a literal Link",
        template: `({ data }) => (
  <>
    {/* the source: {data.secret} is never read */}
    <Text>{data.title}</Text>
    <Link href="https://example.com/about">About this data</Link>
  </>
)`,
        value: { title: "T" },
        requires: "{ title: scalar }",
        draws: "<>[Text[data.title]; Link(lit)[lit]]",
    },
    {
        name: "entities and JSX whitespace",
        template: `({ data }) => (
  <Text>
    &lt;script&gt; is text,   kept
    as one line &amp; {data.a}
  </Text>
)`,
        value: { a: 1 },
        requires: "{ a: scalar }",
        draws: "Text[lit, data.a]",
    },
    {
        name: "a string literal in braces (the coordinator's ruling A)",
        template: `({ data }) => (
  <Text>
    {data.first}{" "}
    {data.last}{'!'}
  </Text>
)`,
        value: { first: "Ada", last: "Lovelace" },
        requires: "{ first: scalar, last: scalar }",
        draws: "Text[data.first, lit, data.last, lit]",
    },
    {
        name: "a chain in parentheses, and a body without them",
        template: `({ data }) => <Li>{(data.x)}</Li>`,
        value: { x: true },
        requires: "{ x: scalar }",
        draws: "Li[data.x]",
    },
    {
        name: "a link from the data with no children",
        template: `({ data }) => <Stack><Link href={data.home} /><Link href={data.logo} /></Stack>`,
        value: { home: "https://a.example/", logo: "https://a.example/logo.png" },
        requires: "{ home: url, logo: url }",
        draws: "Stack[Link(data.home); Link(data.logo)]",
    },
    {
        name: "the same path read as a value and as a URL",
        template: `({ data }) => <Row><Link href={data.url}>{data.url}</Link></Row>`,
        value: { url: "https://a.example/" },
        requires: "{ url: url }",
        draws: "Row[Link(data.url)[data.url]]",
    },
    {
        name: "an inline link in Text and in Li, among text and slots",
        template: `({ data }) => (
  <Stack>
    <Text>See <Link href={data.url}>{data.name}</Link> for {data.n} more</Text>
    <List>{data.items.map(item => <Li>{item.label}: <Link href={item.url}>open</Link></Li>)}</List>
  </Stack>
)`,
        value: { url: "https://a.example/", name: "the list", n: 3, items: [{ label: "a", url: "https://a.example/a" }] },
        requires: "{ url: url, name: scalar, n: scalar, items: { label: scalar, url: url }[] }",
        draws: "Stack[Text[lit, Link(data.url)[data.name], lit, data.n, lit]; List[Li per data.items: item.label, lit, Link(item.url)[lit]]]",
    },
    {
        name: "a map whose body reads nothing from the item",
        template: `({ data }) => <List>{data.items.map(item => <Li>one more</Li>)}</List>`,
        value: { items: [1, 2] },
        requires: "{ items: unknown[] }",
        draws: "List[Li per data.items: lit]",
    },
    {
        name: "data itself an array",
        template: `({ data }) => <List>{data.map(row => <Li>{row.name}</Li>)}</List>`,
        value: [{ name: "a" }],
        requires: "{ name: scalar }[]",
        draws: "List[Li per data: row.name]",
    },
    {
        name: "the erased syntax a TypeScript React prior writes: annotations, as, satisfies, parentheses and !",
        template: `({ data }: { data: { name: string; tags: string[]; site?: string } }) => (
  <Stack>
    <Text>{(data.name as string)}</Text>
    <List>{(data.tags)!.map((t: string) => <Li>{(t)}</Li>)}</List>
    <Link href={data.site!}>{(data).name satisfies string}</Link>
  </Stack>
)`,
        value: { name: "a", tags: ["x", "y"], site: "https://a.example/" },
        type: "{ name: string; tags: string[]; site?: string }",
        requires: "{ name: scalar, tags: scalar[], site: url }",
        draws: "Stack[Text[data.name]; List[Li per data.tags: t]; Link(data.site)[data.name]]",
    },
];
