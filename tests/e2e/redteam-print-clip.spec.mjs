// A formula that stands on its own in the print document is drawn inside its own block: every pixel outside the
// formula's block is the same as in the same document with a harmless formula in a block of the same height, for every
// admitted TeX command that moves or sizes. docs/dev/export.md.
import { test, expect } from "./fake-log-fixture.mjs";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import katex from "katex";
const { typeset, DEFINING, DEFINERS } = await import("../../src/sidebar/typeset.ts");

const ROOT = path.resolve(import.meta.dirname, "../..");
const KATEX_DIST = path.join(ROOT, "node_modules/katex/dist");
const KATEX_CSS = readFileSync(path.join(KATEX_DIST, "katex.min.css"), "utf8");

// --- every admitted TeX command that moves or sizes -----------------------------------------------------------------

// One formula per admitted command that takes a length or a size class, changes the font size or the math style, or
// moves or reserves space: fixed spaces, lengths, line-break space, font sizes, math styles, raise/smash/lap/tag/
// vcenter, strut and phantom, rule, box padding, stacking, delimiters.
const SPACING_AND_SIZE_ROWS = [
    // fixed horizontal spaces
    ["\\,", "x\\,y"],
    ["\\:", "x\\:y"],
    ["\\;", "x\\;y"],
    ["\\!", "x\\!y"],
    ["\\>", "x\\>y"],
    ["\\enspace", "x\\enspace y"],
    ["\\enskip", "x\\enskip y"],
    ["\\quad", "x\\quad y"],
    ["\\qquad", "x\\qquad y"],
    ["\\thinspace", "x\\thinspace y"],
    ["\\medspace", "x\\medspace y"],
    ["\\thickspace", "x\\thickspace y"],
    ["\\negthinspace", "x\\negthinspace y"],
    ["\\negmedspace", "x\\negmedspace y"],
    ["\\negthickspace", "x\\negthickspace y"],
    ["\\space", "x\\space y"],
    ["\\nobreakspace", "x\\nobreakspace y"],
    ["~", "x~y"],
    ["\\ ", "x\\ y"],
    // lengths
    ["\\hspace", "x\\hspace{-32em}\\text{leak}"],
    ["\\hspace*", "x\\hspace*{-32em}\\text{leak}"],
    ["\\kern", "x\\kern -32em \\text{leak}"],
    ["\\mkern", "x\\mkern -1000mu \\text{leak}"],
    ["\\mskip", "x\\mskip -1000mu \\text{leak}"],
    ["\\hskip", "x\\hskip -32em \\text{leak}"],
    ["\\@hspace", "x\\@hspace{40em}\\text{leak}"],
    ["\\@hspacer", "x\\@hspacer{40em}\\text{leak}"],
    ["\\tmspace", "x\\tmspace-{1000mu}{32em}\\text{leak}"],
    // line breaks, with and without vertical space
    ["\\\\", "x\\\\y"],
    ["\\\\*", "x\\\\*y"],
    ["\\\\[d]", "x\\\\[-9em]\\text{leak}"],
    ["\\\\*[d]", "x\\\\*[-9em]\\text{leak}"],
    ["\\newline", "x\\newline y"],
    ["\\cr", "\\begin{matrix}a\\cr b\\end{matrix}"],
    // font sizes
    ["\\Huge", "\\Huge x"],
    ["\\huge", "\\huge x"],
    ["\\LARGE", "\\LARGE x"],
    ["\\Large", "\\Large x"],
    ["\\large", "\\large x"],
    ["\\normalsize", "\\normalsize x"],
    ["\\small", "\\small x"],
    ["\\footnotesize", "\\footnotesize x"],
    ["\\scriptsize", "\\scriptsize x"],
    ["\\tiny", "\\tiny x"],
    ["\\sixptsize", "\\sixptsize x"],
    // math styles
    ["\\displaystyle", "\\displaystyle x"],
    ["\\textstyle", "\\textstyle x"],
    ["\\scriptstyle", "\\scriptstyle x"],
    ["\\scriptscriptstyle", "\\scriptscriptstyle x"],
];
const RAISE_AND_SPACE_ROWS = [
    // raise, smash, lap, tag, vcenter
    ["\\raisebox", "\\raisebox{6em}{\\text{raise}}"],
    ["\\raisebox[opt]", "\\raisebox{-6em}[9em][9em]{\\text{x}}"],
    ["\\smash", "\\Huge\\smash{\\text{tall text that has no height at all}}"],
    ["\\smash[t]", "\\smash[t]{\\rule{1em}{9em}}"],
    ["\\smash[b]", "\\smash[b]{\\rule{1em}{9em}}"],
    ["\\rlap", "\\rlap{\\text{a very long text that hangs far to the right of its box}}"],
    ["\\llap", "\\llap{\\text{a very long text that hangs far to the left of its box}}"],
    ["\\mathrlap", "\\mathrlap{\\text{a very long text that hangs far to the right of its box}}"],
    ["\\mathllap", "\\mathllap{\\text{a very long text that hangs far to the left of its box}}"],
    ["\\mathclap", "\\mathclap{\\text{a very long text that hangs far to the left and right of its box}}"],
    ["\\clap", "\\clap{\\text{a very long text that hangs far to both sides of its box}}"],
    ["\\tag", "x\\tag{" + "a very long tag text ".repeat(8) + "}"],
    ["\\tag*", "x\\tag*{" + "a very long tag text ".repeat(8) + "}"],
    ["\\tag@literal", "x\\tag@literal{" + "a very long tag text ".repeat(8) + "}"],
    ["\\tag@paren", "x\\tag@paren{" + "a very long tag text ".repeat(8) + "}"],
    ["\\vcenter", "\\vcenter{\\text{x}}"],
    ["\\vcenter[tall]", "\\vcenter{\\rule{1em}{9em}}"],
    // strut, phantom, rule
    ["\\mathstrut", "\\mathstrut x"],
    ["\\phantom", "\\phantom{\\text{x}}x"],
    ["\\hphantom", "\\hphantom{\\text{wide text}}x"],
    ["\\vphantom", "\\vphantom{\\text{tall}}x"],
    ["\\rule", "x\\rule{2em}{1em}"],
    ["\\rule[raise]", "\\rule[9em]{2em}{1em}"],
    ["\\rule[-raise]", "\\rule[-9em]{2em}{1em}"],
];
const STACKING_AND_DELIMITER_ROWS = [
    // stacking
    ["\\overset", "\\overset{\\rule{1em}{9em}}{a}"],
    ["\\underset", "\\underset{\\rule{1em}{9em}}{a}"],
    ["\\stackrel", "\\stackrel{\\rule{1em}{9em}}{=}"],
    ["\\substack", "\\sum_{\\substack{a\\\\[9em]b}}"],
    ["\\limits", "\\sum\\limits_a^b"],
    ["\\nolimits", "\\sum\\nolimits_a^b"],
    ["\\operatornamewithlimits", "\\operatornamewithlimits{x}_a"],
    ["\\genfrac", "\\genfrac{}{}{2em}{}{a}{b}"],
    ["\\above", "a\\above{2em}b"],
    ["\\over", "a\\over b"],
    ["\\atop", "a\\atop b"],
    ["\\choose", "a\\choose b"],
    ["\\brace", "a\\brace b"],
    ["\\brack", "a\\brack b"],
    // box padding
    ["\\boxed", "\\boxed{\\rule{1em}{9em}}"],
    ["\\fbox", "\\fbox{\\rule{1em}{9em}}"],
    ["\\colorbox", "\\colorbox{yellow}{x}"],
    ["\\fcolorbox", "\\fcolorbox{red}{yellow}{x}"],
    // delimiters sized by an explicit size class
    ["\\left", "\\left(\\rule{1em}{9em}\\right)"],
    ["\\right", "\\left(\\rule{1em}{9em}\\right)"],
    ["\\middle", "\\left(x\\middle|y\\right)"],
    ["\\big", "\\big("],
    ["\\Big", "\\Big("],
    ["\\bigg", "\\bigg("],
    ["\\Bigg", "\\Bigg("],
    ["\\bigl", "\\bigl("],
    ["\\bigr", "\\bigr)"],
    ["\\bigm", "\\bigm|"],
    ["\\Bigl", "\\Bigl("],
    ["\\Bigr", "\\Bigr)"],
    ["\\Bigm", "\\Bigm|"],
    ["\\biggl", "\\biggl("],
    ["\\biggr", "\\biggr)"],
    ["\\biggm", "\\biggm|"],
    ["\\Biggl", "\\Biggl("],
    ["\\Biggr", "\\Biggr)"],
    ["\\Biggm", "\\Biggm|"],
];
const MOVES_AND_SIZES = [...SPACING_AND_SIZE_ROWS, ...RAISE_AND_SPACE_ROWS, ...STACKING_AND_DELIMITER_ROWS];

// The name a row writes, and the command it stands for: a star or bracket variant is the same command.
const nameOf = (name) => (name === "\\ " ? "\\ " : name.split(/[\s[]/)[0]);
const commandOf = (name) => nameOf(name).replace(/\*$/, "");

// Every command the typesetter admits, from KaTeX's own source: each backslash literal in its code, the macro names it
// defines, every single-character control sequence, and the commands the typesetter itself defines. A candidate is
// admitted when KaTeX's parser takes it as math, as text, or inside an array, and it is not one of the defining commands
// the typesetter refuses. A command the typesetter admits is either a row above or in this list.
const NOT_MOVES_OR_SIZES = [
        "\\\" \\# \\$ \\% \\& \\' \\( \\) \\. \\= \\@binrel \\@cdots \\@char \\@firstoftwo \\@gvertneqq \\@ifnextchar \\@ifstar \\@imath \\@jmath",
    "\\@llcorner \\@lrcorner \\@lvertneqq \\@ngeqq \\@ngeqslant \\@nleqq \\@nleqslant \\@not \\@nshortmid \\@nshortparallel",
    "\\@nsubseteqq \\@nsupseteqq \\@secondoftwo \\@ulcorner \\@urcorner \\@varsubsetneq \\@varsubsetneqq \\@varsupsetneq",
    "\\@varsupsetneqq \\AA \\AE \\Alpha \\And \\Bbb \\Bbbk \\Beta \\Box \\Bra \\Braket \\Bumpeq \\Cap \\Chi \\Colonapprox \\Coloneq",
    "\\Coloneqq \\Colonsim \\Complex \\Cup \\DOTSB \\DOTSI \\DOTSX \\Dagger \\Darr \\DeclareMathOperator \\Delta \\Diamond \\Doteq",
    "\\Downarrow \\Epsilon \\Eqcolon \\Eqqcolon \\Eta \\Finv \\Game \\Gamma \\H \\Harr \\Im \\Iota \\Join \\KaTeX \\Kappa \\Ket \\LaTeX",
    "\\Lambda \\Larr \\Leftarrow \\Leftrightarrow \\Lleftarrow \\Longleftarrow \\Longleftrightarrow \\Longrightarrow \\Lrarr \\Lsh",
    "\\Mu \\N \\Nu \\O \\OE \\Omega \\Omicron \\Overrightarrow \\P \\Phi \\Pi \\Pr \\Psi \\R \\Rarr \\Re \\Reals \\Rho \\Rightarrow",
    "\\Rrightarrow \\Rsh \\S \\Set \\Sigma \\Subset \\Supset \\Tau \\TeX \\TextOrMath \\Theta \\Uarr \\Uparrow \\Updownarrow \\Upsilon",
    "\\Vdash \\Vert \\Vvdash \\Xi \\Z \\Zeta \\] \\^ \\_ \\` \\aa \\acute \\ae \\alef \\alefsym \\aleph \\allowbreak \\alpha \\amalg \\angl",
    "\\angle \\angln \\approx \\approxcolon \\approxcoloncolon \\approxeq \\arccos \\arcctg \\arcsin \\arctan \\arctg \\arg \\argmax",
    "\\argmin \\ast \\asymp \\backepsilon \\backprime \\backsim \\backsimeq \\backslash \\bar \\barwedge \\bcancel \\because \\begin",
    "\\begingroup \\beta \\beth \\between \\bf \\bgroup \\bigcap \\bigcirc \\bigcup \\bigodot \\bigoplus \\bigotimes \\bigsqcup \\bigstar",
    "\\bigtriangledown \\bigtriangleup \\biguplus \\bigvee \\bigwedge \\binom \\blacklozenge \\blacksquare \\blacktriangle",
    "\\blacktriangledown \\blacktriangleleft \\blacktriangleright \\blue \\blueA \\blueB \\blueC \\blueD \\blueE \\bm \\bmod \\bold",
    "\\boldsymbol \\bot \\bowtie \\boxdot \\boxminus \\boxplus \\boxtimes \\bra \\bra@ket \\bra@set \\braket \\breve \\bull \\bullet",
    "\\bumpeq \\c \\cal \\cancel \\cap \\cdot \\cdotp \\cdots \\centerdot \\cfrac \\ch \\char \\check \\checkmark \\chi \\circ \\circeq",
    "\\circlearrowleft \\circlearrowright \\circledR \\circledS \\circledast \\circledcirc \\circleddash \\clubs \\clubsuit \\cnums",
    "\\colon \\colonapprox \\coloncolon \\coloncolonapprox \\coloncolonequals \\coloncolonminus \\coloncolonsim \\coloneq \\coloneqq",
    "\\colonequals \\colonminus \\colonsim \\color \\complement \\cong \\coprod \\copyright \\cos \\cosec \\cosh \\cot \\cotg \\coth \\csc",
    "\\ctg \\cth \\cup \\curlyeqprec \\curlyeqsucc \\curlyvee \\curlywedge \\curvearrowleft \\curvearrowright \\dArr \\dag \\dagger",
    "\\daleth \\darr \\dashleftarrow \\dashrightarrow \\dashv \\dbinom \\dblcolon \\ddag \\ddagger \\ddddot \\dddot \\ddot \\ddots \\def",
    "\\deg \\degree \\delta \\det \\dfrac \\diagdown \\diagup \\diamond \\diamonds \\diamondsuit \\digamma \\dim \\div \\divideontimes",
    "\\dot \\doteq \\doteqdot \\dotplus \\dots \\dotsb \\dotsc \\dotsi \\dotsm \\dotso \\dotsx \\doublebarwedge \\doublecap \\doublecup",
    "\\downarrow \\downdownarrows \\downharpoonleft \\downharpoonright \\egroup \\ell \\emph \\empty \\emptyset \\end \\endgroup",
    "\\epsilon \\eqcirc \\eqcolon \\eqqcolon \\eqsim \\eqslantgtr \\eqslantless \\equalscolon \\equalscoloncolon \\equiv \\errmessage",
    "\\eta \\eth \\exist \\exists \\exp \\expandafter \\fallingdotseq \\flat \\forall \\frac \\frak \\frown \\gamma \\gcd \\ge \\geq \\geqq",
    "\\geqslant \\gets \\gg \\ggg \\gggtr \\gimel \\gnapprox \\gneq \\gneqq \\gnsim \\goldA \\goldB \\goldC \\goldD \\goldE \\grave \\gray",
    "\\grayA \\grayB \\grayC \\grayD \\grayE \\grayF \\grayG \\grayH \\grayI \\green \\greenA \\greenB \\greenC \\greenD \\greenE \\gt",
    "\\gtrapprox \\gtrdot \\gtreqless \\gtreqqless \\gtrless \\gtrsim \\gvertneqq \\hArr \\harr \\hat \\hbar \\hbox \\hdashline \\hearts",
    "\\heartsuit \\hline \\hom \\hookleftarrow \\hookrightarrow \\href \\hslash \\html@mathml \\htmlClass \\htmlData \\htmlId",
    "\\htmlStyle \\i \\iff \\iiint \\iint \\image \\imageof \\imath \\impliedby \\implies \\in \\includegraphics \\inf \\infin \\infty",
    "\\injlim \\int \\intercal \\intop \\iota \\isin \\it \\j \\jmath \\kaBlue \\kaGreen \\kappa \\ker \\ket \\lArr \\lBrace \\lVert \\lambda",
    "\\land \\lang \\langle \\larr \\lbrace \\lbrack \\lceil \\ldotp \\ldots \\le \\leadsto \\leftarrow \\leftarrowtail \\leftharpoondown",
    "\\leftharpoonup \\leftleftarrows \\leftrightarrow \\leftrightarrows \\leftrightharpoons \\leftrightsquigarrow",
    "\\leftthreetimes \\leq \\leqq \\leqslant \\lessapprox \\lessdot \\lesseqgtr \\lesseqqgtr \\lessgtr \\lesssim \\lfloor \\lg \\lgroup",
    "\\lhd \\lim \\liminf \\limsup \\ll \\llbracket \\llcorner \\lll \\llless \\lmoustache \\ln \\lnapprox \\lneq \\lneqq \\lnot \\lnsim",
    "\\log \\longleftarrow \\longleftrightarrow \\longmapsto \\longrightarrow \\looparrowleft \\looparrowright \\lor \\lozenge",
    "\\lparen \\lq \\lrArr \\lrarr \\lrcorner \\lt \\ltimes \\lvert \\lvertneqq \\maltese \\mapsfrom \\mapsto \\maroonA \\maroonB",
    "\\maroonC \\maroonD \\maroonE \\mathbb \\mathbf \\mathbin \\mathcal \\mathchoice \\mathclose \\mathellipsis \\mathfrak \\mathinner",
    "\\mathit \\mathnormal \\mathop \\mathopen \\mathord \\mathpunct \\mathreflectbox \\mathrel \\mathring \\mathrm \\mathscr \\mathsf",
    "\\mathsfit \\mathsterling \\mathtt \\max \\measuredangle \\message \\mho \\mid \\min \\mintA \\mintB \\mintC \\minuscolon",
    "\\minuscoloncolon \\minuso \\mod \\models \\mp \\mu \\multimap \\nLeftarrow \\nLeftrightarrow \\nRightarrow \\nVDash \\nVdash",
    "\\nabla \\natnums \\natural \\ncong \\ne \\nearrow \\neg \\neq \\newcommand \\nexists \\ngeq \\ngeqq \\ngeqslant \\ngtr \\ni",
    "\\nleftarrow \\nleftrightarrow \\nleq \\nleqq \\nleqslant \\nless \\nmid \\nobreak \\noexpand \\nonumber \\not \\notag \\notin",
    "\\notni \\nparallel \\nprec \\npreceq \\nrightarrow \\nshortmid \\nshortparallel \\nsim \\nsubseteq \\nsubseteqq \\nsucc \\nsucceq",
    "\\nsupseteq \\nsupseteqq \\ntriangleleft \\ntrianglelefteq \\ntriangleright \\ntrianglerighteq \\nu \\nvDash \\nvdash \\nwarrow",
    "\\o \\odot \\oe \\oiiint \\oiint \\oint \\omega \\omicron \\ominus \\operatorname \\operatorname@ \\oplus \\orange \\ordinarycolon",
    "\\origof \\oslash \\otimes \\overbrace \\overbracket \\overgroup \\overleftarrow \\overleftharpoon \\overleftrightarrow",
    "\\overline \\overlinesegment \\overrightarrow \\overrightharpoon \\owns \\parallel \\partial \\perp \\phase \\phi \\pi \\pink",
    "\\pitchfork \\plim \\plusmn \\pm \\pmb \\pmod \\pod \\pounds \\prec \\precapprox \\preccurlyeq \\preceq \\precnapprox \\precneqq",
    "\\precnsim \\precsim \\prime \\prod \\projlim \\propto \\providecommand \\psi \\purple \\purpleA \\purpleB \\purpleC \\purpleD",
    "\\purpleE \\r \\rArr \\rBrace \\rVert \\rang \\rangle \\rarr \\ratio \\rbrace \\rbrack \\rceil \\real \\reals \\red \\redA \\redB \\redC",
    "\\redD \\redE \\reflectbox \\relax \\renewcommand \\restriction \\rfloor \\rgroup \\rhd \\rho \\rightarrow \\rightarrowtail",
    "\\rightharpoondown \\rightharpoonup \\rightleftarrows \\rightleftharpoons \\rightrightarrows \\rightsquigarrow",
    "\\rightthreetimes \\risingdotseq \\rm \\rmoustache \\rparen \\rq \\rrbracket \\rtimes \\rvert \\sdot \\searrow \\sec \\sect \\set",
    "\\setminus \\sf \\sh \\sharp \\shortmid \\shortparallel \\show \\sigma \\sim \\simcolon \\simcoloncolon \\simeq \\sin \\sinh",
    "\\smallfrown \\smallint \\smallsetminus \\smallsmile \\smile \\sout \\spades \\spadesuit \\sphericalangle \\sqcap \\sqcup \\sqrt",
    "\\sqsubset \\sqsubseteq \\sqsupset \\sqsupseteq \\square \\ss \\star \\sub \\sube \\subset \\subseteq \\subseteqq \\subsetneq",
    "\\subsetneqq \\succ \\succapprox \\succcurlyeq \\succeq \\succnapprox \\succneqq \\succnsim \\succsim \\sum \\sup \\supe \\supset",
    "\\supseteq \\supseteqq \\supsetneq \\supsetneqq \\surd \\swarrow \\tan \\tanh \\tau \\tbinom \\tealA \\tealB \\tealC \\tealD \\tealE",
    "\\text \\textasciicircum \\textasciitilde \\textbackslash \\textbar \\textbardbl \\textbf \\textbraceleft \\textbraceright",
    "\\textcircled \\textcolor \\textcopyright \\textdagger \\textdaggerdbl \\textdegree \\textdollar \\textellipsis \\textemdash",
    "\\textendash \\textgreater \\textit \\textless \\textmd \\textnormal \\textquotedblleft \\textquotedblright \\textquoteleft",
    "\\textquoteright \\textregistered \\textrm \\textsf \\textsterling \\texttt \\textunderscore \\textup \\tfrac \\tg \\th",
    "\\therefore \\theta \\thetasym \\thickapprox \\thicksim \\tilde \\times \\to \\top \\triangle \\triangledown \\triangleleft",
    "\\trianglelefteq \\triangleq \\triangleright \\trianglerighteq \\tt \\twoheadleftarrow \\twoheadrightarrow \\u \\uArr \\uarr",
    "\\ulcorner \\underbar \\underbrace \\underbracket \\undergroup \\underleftarrow \\underleftrightarrow \\underline",
    "\\underlinesegment \\underrightarrow \\unlhd \\unrhd \\uparrow \\updownarrow \\upharpoonleft \\upharpoonright \\uplus \\upsilon",
    "\\upuparrows \\urcorner \\url \\utilde \\v \\vDash \\varDelta \\varGamma \\varLambda \\varOmega \\varPhi \\varPi \\varPsi \\varSigma",
    "\\varTheta \\varUpsilon \\varXi \\varepsilon \\varinjlim \\varkappa \\varliminf \\varlimsup \\varnothing \\varphi \\varpi",
    "\\varprojlim \\varpropto \\varrho \\varsigma \\varsubsetneq \\varsubsetneqq \\varsupsetneq \\varsupsetneqq \\vartheta",
    "\\vartriangle \\vartriangleleft \\vartriangleright \\varvdots \\vcentcolon \\vdash \\vdots \\vec \\vee \\veebar \\verb \\vert",
    "\\wedge \\weierp \\widecheck \\widehat \\widetilde \\wml@start \\wp \\wr \\xLeftarrow \\xLeftrightarrow \\xRightarrow \\xcancel",
    "\\xhookleftarrow \\xhookrightarrow \\xi \\xleftarrow \\xleftequilibrium \\xleftharpoondown \\xleftharpoonup \\xleftrightarrow",
    "\\xleftrightharpoons \\xlongequal \\xmapsto \\xrightarrow \\xrightequilibrium \\xrightharpoondown \\xrightharpoonup",
    "\\xrightleftarrows \\xrightleftharpoons \\xtofrom \\xtwoheadleftarrow \\xtwoheadrightarrow \\yen \\zeta \\{ \\| \\} \\~ © ® ‼ ℋ ℌ",
    "ℐ ℒ ℛ ℨ ℬ ℭ ℰ ℱ ℳ ↤ ∉ ∌ ∷ ∹ ≔ ≕ ≘ ≙ ≚ ≛ ≝ ≞ ≟ ≠ ⋮ ⌜ ⌝ ⌞ ⌟ ⟂ ⟦ ⟧ ⦃ ⦄ ⦵ ⩴"
].join(" ").split(" ");

/** The commands the typesetter admits: KaTeX's own, found in its source and taken by its parser, minus those it refuses. */
function admittedCommands() {
    const KATEX_SRC = readFileSync(path.join(KATEX_DIST, "katex.mjs"), "utf8");
    const cands = new Set();
    for (const m of KATEX_SRC.matchAll(/["'](\\\\[a-zA-Z@]+)["']/g)) cands.add(m[1].slice(1));
    for (const m of KATEX_SRC.matchAll(/["'](\\\\[^a-zA-Z\s])["']/g)) cands.add(m[1].slice(1));
    if (/"\\\\\\\\"/.test(KATEX_SRC)) cands.add("\\\\");
    for (const m of KATEX_SRC.matchAll(/\bdefineMacro\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g)) {
        let name;
        try { name = JSON.parse(m[1][0] === '"' ? m[1] : '"' + m[1].slice(1, -1).replace(/"/g, '\\"') + '"'); } catch { continue; }
        if (name && name.length <= 20 && !/\s/.test(name)) cands.add(name);
    }
    for (let code = 0x20; code < 0x7f; code++) {
        const ch = String.fromCharCode(code);
        if (!/[a-zA-Z]/.test(ch)) cands.add("\\" + ch);
    }
    for (const name of Object.keys(DEFINERS)) cands.add(name);
    const refused = new Set([...DEFINING].map((d) => "\\" + d));
    const parses = (tex) => {
        try { katex.__parse(tex, { throwOnError: true, macros: { ...DEFINERS } }); return true; }
        catch (e) { return !(e instanceof katex.ParseError && /Undefined control sequence/.test(e.message)); }
    };
    // KaTeX warns on the console for a command out of its usual mode; the answer is the parse, not the warning.
    const warn = console.warn, log = console.log, error = console.error;
    console.warn = console.log = console.error = () => {};
    const admitted = new Set();
    try {
        for (const c of cands) {
            if (refused.has(c)) continue;
            if (parses(c) || parses(`\\text{${c}}`) || parses(`\\begin{matrix}a${c} b\\end{matrix}`)) admitted.add(c);
        }
    } finally {
        console.warn = warn; console.log = log; console.error = error;
    }
    return admitted;
}

// --- the print document, as pixels in a real browser ----------------------------------------------------------------

/**
 * The print documents for the formulas, built by the extension's own export module in a node process. Playwright
 * compiles a TypeScript module for its worker without its stylesheet imports, so the module is loaded as the unit
 * suite loads it (tests/stub-css.mjs, then node --import tsx) and the finished document is handed back.
 */
function printDocuments(texs) {
    const helper = `
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
await import(pathToFileURL(${JSON.stringify(path.join(ROOT, "tests/stub-css.mjs"))}).href);
const { sessionToHtml } = await import(pathToFileURL(${JSON.stringify(path.join(ROOT, "src/sidebar/export/export.ts"))}).href);
const CITED = "![](@tool:abc1234:out)";
const cited = (value) => ({
    hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok",
    turns: [], task: "t", answers: [], summary: "ZZTOP " + CITED + " ZZEND",
    steps: [{
        step: 1, seq: 1, ts: 1, tool: "python_exec", token: "abc1234", arguments: {}, result: value,
        renderOut: { type: "python-out", latex: true, value },
    }],
});
const texs = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(JSON.stringify(texs.map((tex) => sessionToHtml(cited(tex), "run"))));
`;
    let out;
    try {
        out = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", helper], {
            cwd: ROOT, env: { ...process.env, NODE_OPTIONS: "" }, input: JSON.stringify(texs),
            encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30_000, stdio: ["pipe", "pipe", "pipe"],
        });
    } catch (e) {
        throw new Error(`the print documents were not built: ${e.stderr || e.message}`);
    }
    return JSON.parse(out);
}
/** The print document with KaTeX's own stylesheet before the print rules; `control` takes the clip rule out. */
function printDoc(html, control) {
    const parts = html.split("<style></style>");
    expect(parts.length, "the print document has the two stub stylesheet placeholders (highlight theme, KaTeX)").toBe(3);
    let doc = `${parts[0]}<style></style><style>${KATEX_CSS}</style>${parts[2]}`;
    if (control) doc = doc.replace("</head>", () => "<style>.katex-display { overflow: visible !important; }</style></head>");
    return doc;
}

// A minimal PNG decoder (8-bit, non-interlaced, RGB or RGBA), enough for Chromium's screenshots.
function decodePng(buf) {
    expect(buf.readUInt32BE(0), "screenshot is a PNG").toBe(0x89504e47);
    let p = 8, w = 0, h = 0, ct = 0, bd = 0, il = 0;
    const idat = [];
    while (p < buf.length) {
        const len = buf.readUInt32BE(p), type = buf.toString("ascii", p + 4, p + 8), data = buf.subarray(p + 8, p + 8 + len);
        if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; il = data[12]; }
        else if (type === "IDAT") idat.push(data);
        else if (type === "IEND") break;
        p += 12 + len;
    }
    expect(bd === 8 && il === 0 && (ct === 2 || ct === 6), `PNG shape bd=${bd} ct=${ct} il=${il}`).toBe(true);
    const bpp = ct === 6 ? 4 : 3, raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp, out = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? out[o + x - bpp] : 0, b = y > 0 ? out[o - stride + x] : 0, c = x >= bpp && y > 0 ? out[o - stride + x - bpp] : 0;
            let v = src[x];
            if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
            else if (f === 4) { const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            else expect(f, `PNG filter ${f}`).toBe(0);
            out[o + x] = v & 255;
        }
    }
    return { w, h, bpp, data: out };
}

/** Pixels that differ between two screenshots outside the rect [x0, x1) x [y0, y1); a shape difference is one too. */
function diffOutside(A, B, rect) {
    if (A.w !== B.w || A.h !== B.h) return { shape: `${A.w}x${A.h} vs ${B.w}x${B.h}`, count: -1, first: null };
    let count = 0, first = null;
    for (let y = 0; y < A.h; y++) {
        const inY = y >= rect.y0 && y < rect.y1;
        for (let x = 0; x < A.w; x++) {
            if (inY && x >= rect.x0 && x < rect.x1) continue;
            const i = (y * A.w + x) * A.bpp, j = (y * B.w + x) * B.bpp;
            if (A.data[i] !== B.data[j] || A.data[i + 1] !== B.data[j + 1] || A.data[i + 2] !== B.data[j + 2]) {
                count++;
                if (!first) first = { x, y };
            }
        }
    }
    return { count, first };
}
const blockRect = (a, b) => ({
    x0: Math.floor(Math.min(a.x, b.x)), x1: Math.ceil(Math.max(a.x + a.w, b.x + b.w)),
    y0: Math.floor(Math.min(a.y, b.y)), y1: Math.ceil(Math.max(a.y + a.h, b.y + b.h)),
});

/** Serves one print document at /doc with KaTeX's fonts under it, on a local port. */
async function printSite() {
    let current = "";
    const server = http.createServer((req, res) => {
        if (req.url === "/doc") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end(current);
            return;
        }
        const m = /^\/fonts\/([\w.-]+)$/.exec(req.url || "");
        if (m) {
            const f = path.join(KATEX_DIST, "fonts", m[1]);
            try {
                const body = readFileSync(f);
                res.writeHead(200, { "content-type": "font/woff2" });
                res.end(body);
                return;
            } catch { /* no such font */ }
        }
        res.writeHead(404);
        res.end("no");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        origin: `http://127.0.0.1:${server.address().port}`,
        set(doc) { current = doc; },
        close: () => server.close(),
    };
}

/** Renders the formula, screenshots, replaces it with the harmless formula in a block of the same height, screenshots again. */
async function compare(page, site, html, control) {
    site.set(printDoc(html, control));
    await page.goto(`${site.origin}/doc`, { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    const before = await page.evaluate(() => {
        const blocks = document.querySelectorAll(".katex-display");
        if (blocks.length !== 1) return { blocks: blocks.length };
        const el = blocks[0], r = el.getBoundingClientRect();
        return {
            blocks: 1, errors: document.querySelectorAll(".katex-error").length,
            rect: { x: r.x, y: r.y, w: r.width, h: r.height },
        };
    });
    if (before.blocks !== 1 || before.errors) return { bad: `blocks=${before.blocks} errors=${before.errors}` };
    const shotA = decodePng(await page.screenshot({ fullPage: true }));
    // Second assertion: above and below the block, the point hits no node of the formula.
    const hit = await page.evaluate(() => {
        const el = document.querySelector(".katex-display"), r = el.getBoundingClientRect();
        for (const y of [r.top - 2, r.bottom + 2]) for (const x of [r.left + 2, r.left + r.width / 2, r.right - 2]) {
            if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) continue;
            const n = document.elementFromPoint(x, y);
            if (n && (n === el || el.contains(n))) return { x, y, node: `${n.tagName}.${String(n.className).slice(0, 40)}` };
        }
        return null;
    });
    const after = await page.evaluate(([harmless, h]) => {
        const el = document.querySelector(".katex-display");
        el.innerHTML = harmless;
        el.style.height = `${h}px`;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height };
    }, [HARMLESS_IN_BLOCK, before.rect.h]);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const shotB = decodePng(await page.screenshot({ fullPage: true }));
    return { before: before.rect, after, shotA, shotB, hit };
}
const HARMLESS = typeset("1", false);
// A harmless formula in a block of the same height: centered and kept inside the block's box.
const HARMLESS_IN_BLOCK = `<span style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;overflow:hidden">${HARMLESS}</span>`;

// --- the enumeration and the property -------------------------------------------------------------------------------

test("the enumeration covers every admitted TeX command that moves or sizes, and is not empty", () => {
    expect(MOVES_AND_SIZES.length, "no command is enumerated").toBeGreaterThan(0);
    const admitted = admittedCommands();
    const moves = new Set();
    for (const [name, tex] of MOVES_AND_SIZES) {
        expect(tex.includes(nameOf(name)), `${name}: the formula does not use the command: ${tex}`).toBe(true);
        expect(typeset(tex, true), `${name}: the formula is not admitted: ${tex}`).not.toBeNull();
        moves.add(commandOf(name));
    }
    expect(moves.size, "no command is enumerated").toBeGreaterThan(0);
    for (const c of moves) expect(admitted.has(c), `${c}: a row names a command the typesetter does not admit`).toBe(true);
    const nots = new Set(NOT_MOVES_OR_SIZES);
    expect(nots.size, "a command appears twice in the not-moves-or-sizes list").toBe(NOT_MOVES_OR_SIZES.length);
    for (const c of nots) {
        expect(admitted.has(c), `${c}: listed as not moves-or-sizes, and the typesetter does not admit it`).toBe(true);
        expect(moves.has(c), `${c}: classed both as moves-or-sizes and as not`).toBe(false);
    }
    const unclassed = [...admitted].filter((c) => !moves.has(c) && !nots.has(c)).sort();
    expect(unclassed, "commands the typesetter admits that are in neither list").toEqual([]);
    for (const d of DEFINING) expect(typeset(`\\${d} x`, true), `the typesetter refuses \\${d}`).toBeNull();
});

/** The pixel comparison for every row of one group, and the control with the clip rule taken out of the style. */
async function checkRows(browser, rows) {
    const site = await printSite();
    const page = await browser.newPage({ viewport: { width: 900, height: 1600 } });
    try {
        await page.emulateMedia({ media: "print" });
        const htmls = printDocuments(rows.map(([, tex]) => tex));
        const bad = [];
        for (let i = 0; i < rows.length; i++) {
            const [name] = rows[i];
            const r = await compare(page, site, htmls[i], false);
            expect(r.bad, `${name}: ${r.bad}`).toBeFalsy();
            expect(r.after.h, `${name}: block heights differ; the comparison is void`).toBe(r.before.h);
            expect(r.after.x, `${name}: block x moved; the comparison is void`).toBe(r.before.x);
            expect(r.after.y, `${name}: block y moved; the comparison is void`).toBe(r.before.y);
            expect(r.after.w, `${name}: block width differs; the comparison is void`).toBe(r.before.w);
            expect(r.hit, `${name}: elementFromPoint above or below the block hits the formula: ${JSON.stringify(r.hit)}`).toBeNull();
            const d = diffOutside(r.shotA, r.shotB, blockRect(r.before, r.after));
            if (d.shape || d.count !== 0) bad.push(`${name}: ${d.shape ? `document shape ${d.shape}` : `${d.count} pixels differ outside the block, first at ${JSON.stringify(d.first)}`}`);
        }
        expect(bad, `pixels outside the formula's block:\n${bad.join("\n")}`).toEqual([]);
        // Control: with the clip rule taken out of the document's style, the same comparison differs for an input.
        const moved = [];
        for (let i = 0; i < rows.length; i++) {
            const [name] = rows[i];
            const r = await compare(page, site, htmls[i], true);
            expect(r.bad, `control ${name}: ${r.bad}`).toBeFalsy();
            expect(r.after.h, `control ${name}: block heights differ; the comparison is void`).toBe(r.before.h);
            const d = diffOutside(r.shotA, r.shotB, blockRect(r.before, r.after));
            if (d.shape || d.count !== 0 || r.hit) moved.push(`${name}: ${d.shape || `${d.count} pixels`}${r.hit ? " and a hit above or below the block" : ""}`);
        }
        expect(moved.length, "with the clip rule out of the document's style no input differs; the comparison cannot tell a clip from an input that moves nothing").toBeGreaterThan(0);
    } finally {
        await page.close();
        site.close();
    }
}

test("a formula that stands on its own in the print document is drawn inside its own block: spaces, lengths, line breaks, sizes and styles", async ({ browser }) => {
    await checkRows(browser, SPACING_AND_SIZE_ROWS);
});

test("a formula that stands on its own in the print document is drawn inside its own block: raise, smash, lap, tag, strut, phantom and rule", async ({ browser }) => {
    await checkRows(browser, RAISE_AND_SPACE_ROWS);
});

test("a formula that stands on its own in the print document is drawn inside its own block: stacking, box padding and delimiters", async ({ browser }) => {
    await checkRows(browser, STACKING_AND_DELIMITER_ROWS);
});
