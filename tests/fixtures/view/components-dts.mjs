// components-dts.mjs — the declaration file the view conformance test type-checks accepted templates against.
//
// docs/spec/PROVENANCE_TEMPLATES.md, "The governing rule": every accepted template is valid TSX against a declaration
// of the components, with `data` typed as the fixture value's shape. It is kept as a string, written out by the test,
// because a committed `.d.ts` would be read by the repo's own `tsc` with the DOM lib, whose `Text` and `Image` it
// redeclares. Slice 2a adds a `JSX.IntrinsicElements` listing only the admitted HTML elements and their attributes.

/** SLICE 1's components as TypeScript declarations: a component receives `null`, `true` and `false` as children. */
export const VIEW_COMPONENTS_DTS = `
declare namespace JSX {
    interface Element { readonly __view: true }
    interface IntrinsicElements {}
    interface ElementChildrenAttribute { children: {} }
    interface IntrinsicAttributes { key?: string | number | null }
}
type Scalar = string | number | boolean | null | undefined;
type Cells = Scalar | Scalar[];
/** Text and Li also hold an inline Link (Shane, 2026-12-08): every component returns JSX.Element, so the type admits any element; the check is what refuses the others. */
type Inline = Scalar | JSX.Element | (Scalar | JSX.Element)[];
type Block = JSX.Element | JSX.Element[] | string;
type Blocks = Block | Block[];
declare function Stack(p: { children?: Blocks }): JSX.Element;
declare function Row(p: { children?: Blocks }): JSX.Element;
declare function Text(p: { children?: Inline }): JSX.Element;
declare function List(p: { children?: Blocks }): JSX.Element;
declare function Li(p: { children?: Inline }): JSX.Element;
declare function Link(p: { href: string; children?: Cells }): JSX.Element;
declare function Image(p: { src: string; alt?: string }): JSX.Element;
`;
