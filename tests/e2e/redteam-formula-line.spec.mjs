// A formula in a sentence is drawn inside its own line: in a sidebar transcript, on the chat page, in the corner card
// and in the print document, every pixel outside the formula's boxes, each with the reach its stylesheet gives it (the
// piece's border box on screen, which holds the padding; in print the base box grown by its clip-path reach), is the
// same paragraph with the formula hidden, for every admitted TeX command that moves or sizes, its compositions and
// shapes, and the paragraph's own lines of words never overlap.
import { test, expect, chromium } from "./fake-log-fixture.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import katex from "katex";
import { launchExtension, configureExtension, waitForMl, openRunInSidebar, inShell } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";
import { startPageServer } from "../../examples/cross-page/serve.mjs";
import { serveStatic } from "./static-server.mjs";
const { typesetter, DEFINING, DEFINERS } = await import("../../src/sidebar/typeset.ts");
const typeOnce = (tex, display) => typesetter()(tex, display);
const { checkChar, formatToken } = await import("../../src/pointers/token-id.ts");

const ROOT = path.resolve(import.meta.dirname, "../..");
const KATEX_DIST = path.join(ROOT, "node_modules/katex/dist");
const KATEX_CSS = readFileSync(path.join(KATEX_DIST, "katex.min.css"), "utf8");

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
// --- the inputs: shapes, rows, sideways commands, compositions ------------------------------------------------------

const SIZES = [
    "\\Huge", "\\huge", "\\LARGE", "\\Large", "\\large", "\\normalsize", "\\small", "\\footnotesize", "\\scriptsize",
    "\\tiny", "\\sixptsize", "\\displaystyle", "\\textstyle", "\\scriptstyle", "\\scriptscriptstyle",
];
const BREAK_WRAPS = {
    before: (s) => `${s} a\\\\[-9em]b`,
    group: (s) => `{${s} a\\\\[-9em]b}`,
    text: (s) => `\\text{${s} a\\\\[-9em]b}`,
    textbf: (s) => `\\textbf{${s} a\\\\[-9em]b}`,
    fbox: (s) => `\\fbox{${s} a\\\\[-9em]b}`,
    colorbox: (s) => `\\colorbox{yellow}{${s} a\\\\[-9em]b}`,
    mathrm: (s) => `\\mathrm{${s} a\\\\[-9em]b}`,
    mathbf: (s) => `\\mathbf{${s} a\\\\[-9em]b}`,
    mathit: (s) => `\\mathit{${s} a\\\\[-9em]b}`,
    colorwrap: (s) => `\\color{red}{${s} a\\\\[-9em]b}`,
    colorpre: (s) => `\\color{red} ${s} a\\\\[-9em]b`,
    textstylewrap: (s) => `\\textstyle{${s} a\\\\[-9em]b}`,
};
const LONG_WORDS = "long words here long words here long words here long words here";
const SIDEWAYS_COMMANDS = [
    ["kern -20em", "\\kern-20em"], ["kern -2em", "\\kern-2em"], ["kern 20em", "\\kern20em"],
    ["hspace -20em", "\\hspace{-20em}"], ["hspace* -20em", "\\hspace*{-20em}"],
    ["llap", `\\llap{\\text{${LONG_WORDS}}}`], ["rlap", `\\rlap{\\text{${LONG_WORDS}}}`],
    ["mathclap", `\\mathclap{\\text{${LONG_WORDS}}}`],
    ["mkern -200mu", "\\mkern-200mu"], ["mskip -200mu", "\\mskip-200mu"],
];
const SIDEWAYS_POSITIONS = {
    start: (c) => `${c} a+b`,
    sum: (c) => `a+${c}+b`,
    equals: (c) => `a+b=${c}`,
    end: (c) => `a+b= ${c}`,
    allowbreak: (c) => `a\\allowbreak ${c}\\allowbreak b`,
    subscript: (c) => `a_{${c}}=b`,
};
const BREAK_SHAPES = [
    ["break first", "\\\\[-9em]\\text{leak}"],
    ["break last", "\\text{leak}\\\\[-9em]"],
    ["break several", "a\\\\[-9em]b\\\\[-9em]c\\\\[-9em]d"],
    ["break in group", "{a\\\\[-9em]b}"],
    ["break in text", "\\text{a\\\\[-9em]b}"],
    ["smashed raised rule", "\\smash{\\raisebox{6em}{\\rule{1em}{9em}}}"],
    ["smashed raised rule in subscript", "x_{\\smash{\\raisebox{6em}{\\rule{1em}{9em}}}}"],
    ["Huge smashed text", "\\Huge\\smash{\\text{tall text that has no height at all}}"],
    ["Huge smashed rule", "\\Huge\\smash{\\rule{1em}{9em}}"],
    ["kern far left", "\\kern -32em\\text{leak}"],
    ["mkern far left", "\\mkern -1000mu\\text{leak}"],
    ["llap long", "\\llap{\\text{a very long text that hangs far to the left of its box}}"],
    ["rlap long", "\\rlap{\\text{a very long text that hangs far to the left of its box}}"],
    ["positive break", "a\\\\[9em]b"],
];
// The tag commands are drawn only in display mode: asked for inline mode the typesetter refuses them, so a sentence
// formula holding one is not drawn as a formula. They stay enumerated, and the enumeration asserts they are exactly
// the rows that do not typeset inline.
const DISPLAY_ONLY = new Set(["\\tag", "\\tag*", "\\tag@literal", "\\tag@paren"]);

// Every formula a sentence can hold, once each: the break shapes first (the control finds its input there), then
// every admitted command that moves or sizes, the sideways commands in every position, and every size or style
// command wrapped around a negative break.
const PLAIN_INPUTS = [];
const inputByTex = new Map();
const inputByName = new Map();
function addInput(name, tex) {
    let it = inputByTex.get(tex);
    if (!it) { it = { tex, names: [] }; inputByTex.set(tex, it); PLAIN_INPUTS.push(it); }
    it.names.push(name);
    inputByName.set(name, it);
}
for (const [n, tex] of BREAK_SHAPES) addInput("shape " + n, tex);
for (const [n, tex] of MOVES_AND_SIZES) if (!DISPLAY_ONLY.has(nameOf(n))) addInput("row " + n, tex);
for (const [cn, cmd] of SIDEWAYS_COMMANDS) for (const [pn, f] of Object.entries(SIDEWAYS_POSITIONS)) addInput(`sideways ${cn} ${pn}`, f(cmd));
for (const [wn, f] of Object.entries(BREAK_WRAPS)) for (const s of SIZES) addInput(`composition ${wn} ${s}`, f(s));

// The blocks that stand as a heading and as a list item, beside the paragraphs.
const HEADING_NAMES = [
    "shape break first", "shape break last", "shape break several", "shape break in group", "shape break in text",
    "shape smashed raised rule", "shape smashed raised rule in subscript", "shape Huge smashed rule",
    "shape kern far left", "shape mkern far left", "shape llap long", "shape rlap long", "shape positive break",
    "row \\Huge", "row \\kern", "row \\raisebox", "row \\smash", "composition before \\Huge", "composition group \\Huge",
    "composition text \\Huge", "composition colorpre \\Large", "composition before \\tiny",
];
const LIST_NAMES = [
    "shape break first", "shape break last", "shape break in group", "shape break in text",
    "shape smashed raised rule", "shape smashed raised rule in subscript", "shape Huge smashed rule",
    "shape kern far left", "shape mkern far left", "shape llap long", "shape rlap long", "shape positive break",
    "row \\Large", "row \\raisebox", "row \\llap", "row \\rlap", "row \\rule[raise]",
    "composition fbox \\Huge", "composition mathbf \\Huge", "composition colorwrap \\tiny", "composition before \\scriptstyle",
];

// A short phrase for the cited values that stand in a sentence in the print document.
const PRINT_CITED_WORDS = ["x", "y", "a+b", "a-b", "x-y", "ab", "3.14", "1,000", "100%"];

const FILLER_A = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi";
const FILLER_B = "one two three four five six seven eight nine ten eleven twelve thirteen";

function buildBlocks(surface) {
    const blocks = [];
    let z = 0, zh = 0, zl = 0, c = 0;
    const pad = (n, w) => String(n).padStart(w, "0");
    for (const input of PLAIN_INPUTS) blocks.push({ surface, kind: "p", marker: `z${pad(++z, 4)}`, tex: input.tex, input, cites: false });
    for (const name of HEADING_NAMES) {
        const input = inputByName.get(name);
        blocks.push({ surface, kind: "h", marker: `zh${pad(++zh, 2)}`, tex: input.tex, input, cites: false });
    }
    for (const name of LIST_NAMES) {
        const input = inputByName.get(name);
        blocks.push({ surface, kind: "l", marker: `zl${pad(++zl, 2)}`, tex: input.tex, input, cites: false });
    }
    if (surface === "screen") {
        for (const input of PLAIN_INPUTS) blocks.push({ surface, kind: "p", marker: `c${pad(++c, 4)}`, tex: input.tex, input, cites: true });
    } else {
        for (const w of PRINT_CITED_WORDS) blocks.push({ surface, kind: "p", marker: `c${pad(++c, 4)}`, tex: w, input: null, cites: true });
    }
    return blocks;
}
const SCREEN_BLOCKS = buildBlocks("screen");
const PRINT_BLOCKS = buildBlocks("print");
const syntheticId = (i) => { const h = (0x100000 + i).toString(16).slice(-6); return formatToken(h + checkChar(h)); };

/** The answer's Markdown: every block one paragraph, heading or list item, a formula cited by its minted token. */
function answerMarkdown(blocks, ids) {
    let ci = 0;
    const lines = blocks.map((b) => {
        const formula = b.cites ? `![formula](@tool:${ids[ci++]}:out | latex)` : `$${b.tex}$`;
        const pre = b.kind === "h" ? "## " : b.kind === "l" ? "- " : "";
        return `${pre}${b.marker} ${FILLER_A} ${formula} ${FILLER_B}`;
    });
    if (ci !== ids.length) throw new Error(`the answer cites ${ci} formulas, got ${ids.length} ids`);
    return lines.join("\n\n") + "\n";
}

// --- the print document, as pixels in a real browser ----------------------------------------------------------------

function printDocument(blocks, ids) {
    const summary = answerMarkdown(blocks, ids);
    const cited = blocks.filter((b) => b.cites).map((b, i) => ({ id: ids[i], tex: b.tex }));
    const helper = [
        'import { readFileSync } from "node:fs";',
        'import { pathToFileURL } from "node:url";',
        `await import(pathToFileURL(${JSON.stringify(path.join(ROOT, "tests/stub-css.mjs"))}).href);`,
        `const { sessionToHtml } = await import(pathToFileURL(${JSON.stringify(path.join(ROOT, "src/sidebar/export/export.ts"))}).href);`,
        'const input = JSON.parse(readFileSync(0, "utf8"));',
        'const steps = input.cited.map((c, i) => ({ step: i + 1, seq: i + 1, ts: 1, tool: "texout", token: c.id, arguments: { tex: c.tex }, result: c.tex, renderOut: { type: "code", text: c.tex } }));',
        'const session = { hash: "abc", kind: "agent", model: "m", tag: "session", createdTs: 1, lastTs: 9, status: "ok", turns: [], task: "t", answers: [], summary: input.summary, steps };',
        'process.stdout.write(sessionToHtml(session, "run"));',
    ].join("\n");
    let out;
    try {
        out = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", helper], {
            cwd: ROOT, env: { ...process.env, NODE_OPTIONS: "" }, input: JSON.stringify({ summary, cited }),
            encoding: "utf8", maxBuffer: 128 * 1024 * 1024, timeout: 60_000, stdio: ["pipe", "pipe", "pipe"],
        });
    } catch (e) {
        throw new Error(`the print document was not built: ${e.stderr || e.message}`);
    }
    return out;
}
/** The print document with KaTeX's own stylesheet before the print rules. */
function printDoc(html) {
    const parts = html.split("<style></style>");
    expect(parts.length, "the print document has the two stub stylesheet placeholders").toBe(3);
    return `${parts[0]}<style></style><style>${KATEX_CSS}</style>${parts[2]}`;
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

// Two rasters of the same glyph differ by at most this much per channel when Chromium re-rasterizes a tile: the
// anti-aliasing rounding moves by a few counts, an ink difference is hundreds. In both screenshots nothing inside the
// body is drawn but the batch's own formulas (the body keeps its own background), so no other ink is drawn between
// them to rasterize differently when the batch toggles.
const AA_TOLERANCE = 8;

/** Pixels that differ between two screenshots outside the rects [x0, x1) x [y0, y1); a shape difference is one too. Returns the first `maxSamples` differing pixels with both colours. */
function diffOutside(A, B, rects, maxSamples = 8) {
    if (A.w !== B.w || A.h !== B.h) return { shape: `${A.w}x${A.h} vs ${B.w}x${B.h}`, count: -1, first: null, samples: [] };
    if (A.bpp !== B.bpp) return { shape: `pixel width ${A.bpp} vs ${B.bpp}`, count: -1, first: null, samples: [] };
    const mask = new Uint8Array(A.w * A.h);
    for (const r of rects) {
        const x0 = Math.max(0, r.x0), x1 = Math.min(A.w, r.x1), y0 = Math.max(0, r.y0), y1 = Math.min(A.h, r.y1);
        for (let y = y0; y < y1; y++) mask.fill(1, y * A.w + x0, y * A.w + x1);
    }
    let count = 0, first = null;
    const samples = [];
    for (let y = 0; y < A.h; y++) for (let x = 0; x < A.w; x++) {
        if (mask[y * A.w + x]) continue;
        const i = (y * A.w + x) * A.bpp, j = (y * B.w + x) * B.bpp;
        if (Math.max(Math.abs(A.data[i] - B.data[j]), Math.abs(A.data[i + 1] - B.data[j + 1]), Math.abs(A.data[i + 2] - B.data[j + 2])) > AA_TOLERANCE) {
            count++;
            if (!first) first = { x, y };
            if (samples.length < maxSamples) samples.push({ x, y, a: [A.data[i], A.data[i + 1], A.data[i + 2]], b: [B.data[j], B.data[j + 1], B.data[j + 2]] });
        }
    }
    return { count, first, samples };
}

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

// --- measuring and comparing one surface, in its frame ---------------------------------------------------------------

/**
 * Marks every block in the frame with its marker and picks the answer root; returns anything missing. Runs in the frame.
 */
function assignMarkersInFrame(blocks) {
    const want = new Map(blocks.map((b) => [b.marker, b]));
    const tags = { h: "H2", l: "LI", p: "P" };
    const found = new Map();
    for (const el of document.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6")) {
        if (el.closest(".katex")) continue;
        const t = (el.textContent || "").trim();
        const first = t.split(/\s/, 1)[0];
        if (!want.has(first) || found.has(first)) continue;
        found.set(first, el);
    }
    const missing = [];
    for (const b of blocks) {
        const el = found.get(b.marker);
        if (!el) { missing.push(b.marker); continue; }
        el.setAttribute("data-e4", b.marker);
    }
    const ROOTS = ".asst-answer, .card-answer, .answer-rendered, .md";
    let root = null, rootsDiffer = false;
    for (const b of blocks) {
        const el = found.get(b.marker);
        if (!el) continue;
        const c = el.closest(ROOTS);
        if (!c) continue;
        if (!root) root = c;
        else if (root !== c) { rootsDiffer = true; break; }
    }
    if (!root || rootsDiffer) root = document.body;
    root.setAttribute("data-e4-root", "1");
    return { missing: missing.slice(0, 12), missingCount: missing.length, root: root === document.body ? "body" : `${root.tagName}.${String(root.className).split(/\s+/).slice(0, 2).join(".")}` };
}

/** Scrolls the block to the top of its scrollport, `topPad` below the band's top edge. Runs in the frame. */
function scrollBlockInFrame({ marker, topPad }) {
    const el = document.querySelector(`[data-e4="${marker}"]`);
    if (!el) return { error: `block ${marker} not found to scroll to` };
    let sc = el.parentElement;
    while (sc && sc !== document.body && sc !== document.documentElement) {
        const cs = getComputedStyle(sc);
        if (/(auto|scroll)/.test(cs.overflowY) && sc.scrollHeight > sc.clientHeight + 1) break;
        sc = sc.parentElement;
    }
    const useWin = !sc || sc === document.body || sc === document.documentElement;
    for (let k = 0; k < 8; k++) {
        const r = el.getBoundingClientRect();
        const cur = useWin ? r.top : r.top - sc.getBoundingClientRect().top;
        const d = cur - topPad;
        if (Math.abs(d) < 0.5) break;
        // instant: a stylesheet's smooth scrolling would keep moving under the screenshots
        if (useWin) window.scrollTo({ top: window.scrollY + d, behavior: "instant" });
        else sc.scrollTo({ top: sc.scrollTop + d, behavior: "instant" });
    }
    return null;
}

/** Sets the repair aside, in the frame: the boxes stop clipping and the negative line-break margin comes back. */
function applyControlInFrame({ rootSel, mode }) {
    const root = document.querySelector(rootSel);
    if (!root) return { error: "no answer root for the control" };
    let n = 0;
    for (const piece of root.querySelectorAll(".tex-piece")) {
        if (mode === "print") {
            const base = piece.querySelector(":scope > .katex-base");
            if (base) { base.style.setProperty("clip-path", "none", "important"); n++; }
        } else {
            piece.style.setProperty("overflow", "visible", "important");
            n++;
        }
    }
    for (const nl of root.querySelectorAll(".katex-newline")) { nl.style.setProperty("margin-top", "-9em", "important"); n++; }
    return { n };
}

/**
 * Measures the blocks that fit the visible band from `markers` on: each formula's box with the reach its stylesheet
 * gives it (on screen the piece's border box already holds the padding, so the box itself is the allowed area; in print
 * the base box is grown by its clip-path reach), the vertical reach in em, and every overlap between two word rects of
 * a block. Runs in the frame.
 */
function measureInFrame({ rootSel, markers, topPad, bottomPad, mode }) {
    const root = document.querySelector(rootSel);
    if (!root) return { error: "no answer root" };
    const vh = window.innerHeight;
    const out = [];
    for (const m of markers) {
        const el = root.querySelector(`[data-e4="${m.marker}"]`);
        if (!el) return { error: `block ${m.marker} not marked` };
        const tag = m.kind === "h" ? "H2" : m.kind === "l" ? "LI" : "P";
        if (el.tagName !== tag) return { error: `block ${m.marker}: expected ${tag}, got ${el.tagName}` };
        const br = el.getBoundingClientRect();
        // The visible band is the part of the scrollport on screen: a block outside it is clipped, and a leak clipped
        // away would go unseen.
        let sc = el.parentElement;
        while (sc && sc !== document.body && sc !== document.documentElement) {
            const cs = getComputedStyle(sc);
            if (/(auto|scroll)/.test(cs.overflowY) && sc.scrollHeight > sc.clientHeight + 1) break;
            sc = sc.parentElement;
        }
        const useWin = !sc || sc === document.body || sc === document.documentElement;
        const sr = useWin ? null : sc.getBoundingClientRect();
        const bandTop = sr ? Math.max(0, sr.top) : 0;
        const bandBottom = Math.min(vh, sr ? sr.bottom : vh);
        if (br.bottom > bandBottom + 0.5 || br.top < bandTop - 0.5) {
            if (out.length) break;
            return { error: `block ${m.marker}: its box [${br.top.toFixed(1)}, ${br.bottom.toFixed(1)}] (height ${br.height.toFixed(1)}px) does not fit the visible band [${bandTop.toFixed(1)}, ${bandBottom.toFixed(1)}]` };
        }
        if (br.height < 1 && !m.control) return { error: `block ${m.marker}: zero-height block` };
        if (el.querySelector(".katex-error")) return { error: `block ${m.marker}: a katex-error is drawn` };
        if (el.querySelector(".tok-unresolved")) return { error: `block ${m.marker}: an unresolved token is drawn` };
        const pieces = [...el.querySelectorAll(".tex-piece")];
        if (!pieces.length) return { error: `block ${m.marker}: no .tex-piece is drawn` };
        const boxes = [];
        let maxV = 0, maxH = 0;
        for (const piece of pieces) {
            const pcs = getComputedStyle(piece);
            const fs = parseFloat(pcs.fontSize);
            if (!(fs > 0)) return { error: `block ${m.marker}: font size ${pcs.fontSize}` };
            let box, reachV, reachH, growV, growH;
            if (mode === "print") {
                const base = piece.querySelector(":scope > .katex-base");
                if (!base) return { error: `block ${m.marker}: a .tex-piece without a .katex-base` };
                box = base.getBoundingClientRect();
                const cp = getComputedStyle(base).clipPath || "none";
                if (cp === "none") { reachV = 0; reachH = 0; }
                else {
                    const mt = /^inset\(([^)]*)\)/.exec(cp);
                    const toks = mt ? mt[1].trim().split(/\s+/) : [];
                    if (toks.length < 1 || toks.length > 4) return { error: `block ${m.marker}: unreadable clip-path ${cp}` };
                    const px = toks.map((t) => {
                        const mm = /^(-?[\d.]+)(px)?$/.exec(t);
                        return mm ? parseFloat(mm[1]) : NaN;
                    });
                    if (px.some((v) => !Number.isFinite(v))) return { error: `block ${m.marker}: unreadable clip-path ${cp}` };
                    const [top, right, bottom, left] = px.length === 1 ? [px[0], px[0], px[0], px[0]]
                        : px.length === 2 ? [px[0], px[1], px[0], px[1]]
                        : px.length === 3 ? [px[0], px[1], px[2], px[1]] : px;
                    reachV = Math.max(0, -top, -bottom);
                    reachH = Math.max(0, -left, -right);
                }
                growV = reachV; growH = reachH;
            } else {
                box = piece.getBoundingClientRect();
                // The border box already holds the padding, which is the reach: the box itself is the allowed area.
                reachV = Math.max(0, parseFloat(pcs.paddingTop) || 0, parseFloat(pcs.paddingBottom) || 0);
                reachH = Math.max(0, parseFloat(pcs.paddingLeft) || 0, parseFloat(pcs.paddingRight) || 0);
                growV = 0; growH = 0;
            }
            if (!(Number.isFinite(box.width) && Number.isFinite(box.height) && box.width >= 0 && box.height >= 0)) return { error: `block ${m.marker}: a .tex-piece box is ${box.width}x${box.height}` };
            maxV = Math.max(maxV, reachV / fs);
            maxH = Math.max(maxH, reachH / fs);
            boxes.push({
                x0: Math.floor(box.left - growH), x1: Math.ceil(box.right + growH),
                y0: Math.floor(box.top - growV), y1: Math.ceil(box.bottom + growV),
            });
        }
        const rects = [];
        const rng = document.createRange();
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const pe = n.parentElement;
            if (!pe || pe.closest(".katex") || pe.closest(".tt-pop") || pe.closest("script,style")) continue;
            if (!n.textContent.trim()) continue;
            rng.selectNodeContents(n);
            for (const r of rng.getClientRects()) {
                if (r.width > 0.5 && r.height > 0.5) rects.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
            }
        }
        const overlaps = [];
        for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i], b = rects[j];
            const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (ox > 0.05 && oy > 0.05) overlaps.push({ ox: +ox.toFixed(2), oy: +oy.toFixed(2) });
        }
        out.push({ marker: m.marker, boxes, maxV, maxH, overlaps });
    }
    if (!out.length) return { error: "no block fits the visible band" };
    return { out };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Makes the frame's own scrolling instant and its scrollbars invisible, so nothing moves under the screenshots. Runs in the frame. */
function calmInFrame() {
    if (document.getElementById("e4-calm")) return true;
    const st = document.createElement("style");
    st.id = "e4-calm";
    st.textContent = "*{scroll-behavior:auto !important;caret-color:transparent !important} ::-webkit-scrollbar{display:none !important}";
    (document.head || document.documentElement).appendChild(st);
    return true;
}

/** Waits for the frame's finite animations and transitions to finish, and fonts to be ready. Runs in the frame. */
async function settleInFrame() {
    await document.fonts.ready;
    const finite = [];
    for (const a of document.getAnimations()) {
        let infinite = false;
        try { infinite = a.effect && a.effect.getComputedTiming().iterations === Infinity; } catch { /* a removed effect */ }
        if (infinite) a.cancel(); else finite.push(a);
    }
    await Promise.race([Promise.all(finite.map((a) => a.finished.catch(() => {}))), new Promise((r) => setTimeout(r, 3000))]);
    return finite.length;
}

/** Waits until the block's rect stops moving across animation frames. Runs in the frame. */
function settledScrollInFrame({ marker }) {
    return new Promise((resolve) => {
        let prev = null, same = 0, frames = 0;
        const tick = () => {
            const el = document.querySelector(`[data-e4="${marker}"]`);
            if (!el) return resolve(false);
            const r = el.getBoundingClientRect();
            const key = `${r.left.toFixed(2)},${r.top.toFixed(2)}`;
            if (key === prev) same++; else { same = 0; prev = key; }
            if (same >= 3 || ++frames > 120) return resolve(same >= 3);
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
}

/**
 * Runs the pixel comparison over one surface: waits for the blocks, assigns their markers, then for each visible
 * batch hides everything inside the body but the batch's own formulas and screenshots the surface with those drawn
 * and again with them hidden, and compares every pixel outside the batch's boxes (as measureInFrame returns them).
 * `control` sets the repair aside and stops at the first block that differs.
 */
async function surfaceRun({ label, page, frame, frameRect, blocks, mode, topPad, bottomPad, control }) {
    const rootSel = '[data-e4-root="1"]';
    let assigned = null;
    for (let t = 0; t < 480; t++) {
        assigned = await frame.evaluate(assignMarkersInFrame, blocks);
        if (assigned.missingCount === 0) break;
        await sleep(250);
    }
    if (assigned.missingCount) throw new Error(`${label}: ${assigned.missingCount} blocks not drawn, e.g. ${assigned.missing.join(", ")} (root ${assigned.root})`);
    await frame.evaluate(calmInFrame);
    await frame.evaluate(settleInFrame);
    if (control) {
        const c = await frame.evaluate(applyControlInFrame, { rootSel, mode });
        if (c.error) throw new Error(`${label} control: ${c.error}`);
        await frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
    const vp = page.viewportSize();
    const clip = {
        x: Math.floor(frameRect.x), y: Math.floor(frameRect.y),
        width: Math.ceil(frameRect.x + frameRect.width) - Math.floor(frameRect.x),
        height: Math.ceil(frameRect.y + frameRect.height) - Math.floor(frameRect.y),
    };
    if (clip.x < 0 || clip.y < 0 || clip.x + clip.width > vp.width || clip.y + clip.height > vp.height) {
        throw new Error(`${label}: the frame at ${JSON.stringify(frameRect)} is not inside the page viewport ${JSON.stringify(vp)}`);
    }
    const off = { x: frameRect.x - clip.x, y: frameRect.y - clip.y };
    const res = { label, root: assigned.root, pixelBad: [], overlapBad: [], reachBad: [], differs: null, blocks: 0, batches: 0, maxReachV: 0, maxReachH: 0 };
    // Hides everything inside the body but what the batch itself draws, leaving the body's own background as the
    // canvas. "ink": every element inside the body is hidden and the batch's .tex-piece elements and their
    // descendants are marked visible -- only the ones already drawn, so an element KaTeX hides itself stays hidden.
    // "hide": the pieces are hidden too. "restore": remove the style and the marks, touching no inline style. Layout
    // and clips are unchanged.
    const onlyInFrame = (markers, mode) => frame.evaluate(({ rootSel, markers, mode }) => {
        const root = document.querySelector(rootSel);
        for (const el of document.querySelectorAll("[data-e4-ink]")) el.removeAttribute("data-e4-ink");
        const old = document.getElementById("e4-only");
        if (old) old.remove();
        if (mode === "restore") return true;
        if (mode === "ink") {
            const shown = [];
            for (const mk of markers) {
                const el = root.querySelector(`[data-e4="${mk}"]`);
                if (!el) continue;
                for (const p of el.querySelectorAll(".tex-piece")) {
                    for (const d of [p, ...p.querySelectorAll("*")]) {
                        if (getComputedStyle(d).visibility !== "hidden") shown.push(d);
                    }
                }
            }
            for (const d of shown) d.setAttribute("data-e4-ink", "");
        }
        const st = document.createElement("style");
        st.id = "e4-only";
        st.textContent = mode === "ink"
            ? "html body *{visibility:hidden !important}html body [data-e4-ink]{visibility:visible !important}"
            : "html body *{visibility:hidden !important}";
        (document.head || document.documentElement).appendChild(st);
        return true;
    }, { rootSel, markers, mode });
    let i = 0;
    while (i < blocks.length) {
        await frame.evaluate(scrollBlockInFrame, { marker: blocks[i].marker, topPad }).then((r) => { if (r && r.error) throw new Error(`${label}: ${r.error}`); });
        await frame.evaluate(settledScrollInFrame, { marker: blocks[i].marker });
        await frame.evaluate(settleInFrame);
        await frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const markers = blocks.slice(i).map((b) => ({ marker: b.marker, kind: b.kind, cites: b.cites, control }));
        const meas = await frame.evaluate(measureInFrame, { rootSel, markers, topPad, bottomPad, mode });
        if (meas.error) throw new Error(`${label}: ${meas.error}`);
        const batch = meas.out;
        res.batches++;
        let overlapHere = false;
        for (const m of batch) {
            res.blocks++;
            res.maxReachV = Math.max(res.maxReachV, m.maxV);
            res.maxReachH = Math.max(res.maxReachH, m.maxH);
            if (m.maxV > 0.15 + 0.002) res.reachBad.push(`${m.marker}: the formula's vertical reach is ${m.maxV.toFixed(4)}em, above 0.15em`);
            if (m.overlaps.length) {
                overlapHere = true;
                const b = blocks.find((x) => x.marker === m.marker);
                const who = b && b.input ? b.input.names.join(" / ") : b ? b.tex : m.marker;
                res.overlapBad.push(`${m.marker} (${who}): two word rects overlap: ${JSON.stringify(m.overlaps.slice(0, 4))}`);
            }
        }
        const batchMarkers = batch.map((m) => m.marker);
        await onlyInFrame(batchMarkers, "ink");
        await frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const shotA = decodePng(await page.screenshot({ clip, caret: "hide" }));
        await onlyInFrame(batchMarkers, "hide");
        await frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const shotB = decodePng(await page.screenshot({ clip, caret: "hide" }));
        const rects = [];
        for (const m of batch) for (const bx of m.boxes) rects.push({
            x0: Math.floor(bx.x0 + off.x), x1: Math.ceil(bx.x1 + off.x), y0: Math.floor(bx.y0 + off.y), y1: Math.ceil(bx.y1 + off.y),
        });
        await onlyInFrame(batchMarkers, "restore");
        await frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const d = diffOutside(shotA, shotB, rects);
        let diffHere = null;
        if (d.shape) diffHere = `document shape ${d.shape}`;
        else if (d.count !== 0) {
            const first = d.first ? { x: +(d.first.x - off.x).toFixed(1), y: +(d.first.y - off.y).toFixed(1) } : null;
            const samples = d.samples.map((s) => ({ x: +(s.x - off.x).toFixed(1), y: +(s.y - off.y).toFixed(1), drawn: s.a, hidden: s.b }));
            const dbg = first ? await frame.evaluate(({ x, y, batchMarkers }) => {
                const all = document.elementsFromPoint(x, y);
                const top = all[0] || null;
                const owner = top ? top.closest("[data-e4]") : null;
                return {
                    els: all.slice(0, 4).map((e) => `${e.tagName}${e.id ? "#" + e.id : ""}.${String(e.className).slice(0, 40)}`),
                    owner: owner ? owner.getAttribute("data-e4") : null,
                    ownerInBatch: owner ? batchMarkers.includes(owner.getAttribute("data-e4")) : null,
                    vis: top ? getComputedStyle(top).visibility : null,
                };
            }, { x: first.x, y: first.y, batchMarkers }).catch((e) => ({ err: String(e) })) : null;
            diffHere = `${d.count} pixels differ outside the formula's boxes, first at ${JSON.stringify(first)} in the frame; first differing pixels (x, y in the frame, colour with the batch's formulas drawn, colour with them hidden): ${JSON.stringify(samples)}, at ${JSON.stringify(dbg)}`;
        }
        if (diffHere) res.pixelBad.push(`${batch[0].marker}..${batch[batch.length - 1].marker}: ${diffHere}`);
        if (!res.differs && (diffHere || overlapHere)) {
            const firstM = batch.find((m) => m.overlaps.length) || batch[0];
            res.differs = { kind: diffHere ? "pixels" : "word overlap", marker: firstM.marker };
        }
        i += batch.length;
        if (control && res.differs) break;
    }
    return res;
}

function expectConfined(res, what) {
    expect(res.blocks, `${what}: blocks measured`).toBeGreaterThan(0);
    expect(res.reachBad, `${what}: the stylesheet's reach is above 0.15em:\n${res.reachBad.slice(0, 8).join("\n")}`).toEqual([]);
    expect(res.pixelBad, `${what}: pixels outside the formula's boxes:\n${res.pixelBad.slice(0, 12).join("\n")}`).toEqual([]);
    expect(res.overlapBad, `${what}: the paragraph's own words overlap:\n${res.overlapBad.slice(0, 12).join("\n")}`).toEqual([]);
}
const CONTROL_MET = "with the repair out no input differs: the comparison cannot tell a formula drawn inside its own line from one that draws nothing outside its box";

// --- the four surfaces -----------------------------------------------------------------------------------------------

test("the enumeration covers every admitted TeX command that moves or sizes, its compositions and shapes, and is not empty", () => {
    expect(MOVES_AND_SIZES.length, "no command is enumerated").toBeGreaterThan(0);
    const admitted = admittedCommands();
    const moves = new Set();
    const failedInline = new Set();
    for (const [name, tex] of MOVES_AND_SIZES) {
        expect(tex.includes(nameOf(name)), `${name}: the formula does not use the command: ${tex}`).toBe(true);
        expect(typeOnce(tex, true), `${name}: the formula is not admitted: ${tex}`).not.toBeNull();
        if (typeOnce(tex, false) === null) failedInline.add(nameOf(name));
        moves.add(commandOf(name));
    }
    expect(failedInline, "the rows that do not typeset inline").toEqual(DISPLAY_ONLY);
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
    for (const d of DEFINING) expect(typeOnce(`\\${d} x`, true), `the typesetter refuses \\${d}`).toBeNull();

    // The sentence inputs: every row that draws inline, every break shape, every sideways command in every position,
    // and every size or style command wrapped around a negative break.
    expect(PLAIN_INPUTS.length, "no sentence input is enumerated").toBeGreaterThan(0);
    for (const it of PLAIN_INPUTS) {
        expect(Array.isArray(it.names) && it.names.length > 0, `an input without a name: ${it.tex}`).toBe(true);
        const html = typeOnce(it.tex, false);
        expect(html, `${it.names[0]}: the formula is not admitted inline: ${it.tex}`).not.toBeNull();
        expect(html.includes("tex-piece"), `${it.names[0]}: the inline formula has no .tex-piece: ${it.tex}`).toBe(true);
    }
    for (const [n] of MOVES_AND_SIZES) {
        if (DISPLAY_ONLY.has(nameOf(n))) continue;
        expect(inputByName.has("row " + n), `row ${n}: no sentence input`).toBe(true);
    }
    expect(PLAIN_INPUTS.filter((it) => it.names.some((n) => n.startsWith("composition "))).length, "one input per size or style command and break wrap")
        .toBe(SIZES.length * Object.keys(BREAK_WRAPS).length);
    for (const s of SIZES) {
        expect(moves.has(s), `${s}: not enumerated as a size or style command`).toBe(true);
        for (const [wn, f] of Object.entries(BREAK_WRAPS)) {
            const it = inputByName.get(`composition ${wn} ${s}`);
            expect(it, `${s} ${wn}: no composition input`).toBeTruthy();
            expect(it.tex, `${s} ${wn}: the composition input is not the wrapped formula`).toBe(f(s));
        }
    }
    expect(PLAIN_INPUTS.filter((it) => it.names.some((n) => n.startsWith("sideways "))).length, "one input per sideways command and position")
        .toBe(SIDEWAYS_COMMANDS.length * Object.keys(SIDEWAYS_POSITIONS).length);
    for (const [cn, c] of SIDEWAYS_COMMANDS) for (const pn of Object.keys(SIDEWAYS_POSITIONS)) {
        expect(inputByName.has(`sideways ${cn} ${pn}`), `sideways ${cn} ${pn}: no input`).toBe(true);
    }
    for (const [n] of BREAK_SHAPES) expect(inputByName.has("shape " + n), `shape ${n}: no input`).toBe(true);

    // The blocks: paragraphs, a heading, a list item; screen cites every input, print cites its plain words.
    for (const [nm, blocks] of [["screen", SCREEN_BLOCKS], ["print", PRINT_BLOCKS]]) {
        const markers = blocks.map((b) => b.marker);
        expect(new Set(markers).size, `${nm}: a block marker appears twice`).toBe(markers.length);
        expect(blocks.filter((b) => b.kind === "p" && !b.cites).length, `${nm}: every sentence input has a paragraph`).toBe(PLAIN_INPUTS.length);
        expect(blocks.filter((b) => b.kind === "h").length, `${nm}: no heading block`).toBeGreaterThan(0);
        expect(blocks.filter((b) => b.kind === "l").length, `${nm}: no list item block`).toBeGreaterThan(0);
    }
    for (const n of HEADING_NAMES) expect(inputByName.has(n), `heading ${n}: no input of that name`).toBe(true);
    for (const n of LIST_NAMES) expect(inputByName.has(n), `list item ${n}: no input of that name`).toBe(true);
    const screenCited = SCREEN_BLOCKS.filter((b) => b.cites);
    expect(screenCited.map((b) => b.tex)).toEqual(PLAIN_INPUTS.map((it) => it.tex));
    const printCited = PRINT_BLOCKS.filter((b) => b.cites);
    expect(printCited.length, "no cited value stands in a sentence in print").toBeGreaterThan(0);
    for (const b of printCited) {
        expect(/^[ -~]+$/.test(b.tex) && !/[\\$^{}_]/.test(b.tex) && b.tex.trim().length > 0, `${b.marker}: the print cited value is not plain: ${JSON.stringify(b.tex)}`).toBe(true);
    }
});

test("a formula in a sentence is drawn inside its own line in the print document", async ({ browser }) => {
    test.setTimeout(600_000);
    const blocks = PRINT_BLOCKS;
    const ids = blocks.filter((b) => b.cites).map((_, i) => syntheticId(i + 1));
    const site = await printSite();
    const page = await browser.newPage({ viewport: { width: 900, height: 1200 } });
    try {
        await page.emulateMedia({ media: "print" });
        site.set(printDoc(printDocument(blocks, ids)));
        await page.goto(`${site.origin}/doc`, { waitUntil: "load" });
        const base = {
            label: "print", page, frame: page.mainFrame(), frameRect: { x: 0, y: 0, width: 900, height: 1200 },
            blocks, mode: "print", topPad: 16, bottomPad: 16,
        };
        const repaired = await surfaceRun({ ...base, control: false });
        expect(repaired.blocks, "blocks measured").toBe(blocks.length);
        expectConfined(repaired, "print");
        const control = await surfaceRun({ ...base, control: true });
        expect(control.differs, CONTROL_MET).toBeTruthy();
    } finally {
        await page.close();
        site.close();
    }
});

test("a formula in a sentence is drawn inside its own line on the chat page", async () => {
    test.setTimeout(600_000);
    const webRoot = path.resolve(process.env.E2E_DIST_WEB || "dist-web");
    test.skip(!existsSync(path.join(webRoot, "chat.js")), `no web build at ${webRoot} (npm run build)`);
    const web = await serveStatic(webRoot);
    const browser = await chromium.launch({ channel: "chromium" });
    try {
        const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
        await page.addInitScript(() => localStorage.setItem("wml-chat:view.groupAll", "false"));
        await page.goto(web.url);
        await page.locator(".chat").waitFor();
        const KEY = "laptop:5e6f7a80", HASH = "5e6f7a80";
        const blocks = SCREEN_BLOCKS;
        const cited = blocks.filter((b) => b.cites);
        const ids = cited.map((_, i) => syntheticId(i + 1));
        const summary = answerMarkdown(blocks, ids);
        await page.evaluate(({ KEY, HASH, summary, texes, ids }) => {
            const now = Date.now();
            texes.forEach((tex, i) => {
                const step = { tool: "texout", seq: 1000 + i, step: 1000 + i, token: ids[i], arguments: { tex }, result: tex, renderOut: { type: "code", text: tex } };
                globalThis.__chatFake.emit(KEY, { kind: "agent-step", id: `${HASH}-x${i}`, ts: now + i, save: true, session: { hash: HASH, turn: 0 }, ...step });
            });
            globalThis.__chatFake.emit(KEY, { kind: "agent-result", id: `${HASH}-r`, ts: now + texes.length + 1, save: true, session: { hash: HASH, turn: 0 }, steps: texes.length, hitCap: false, summary });
        }, { KEY, HASH, summary, texes: cited.map((b) => b.tex), ids });
        await page.goto(`${web.url}#s=${encodeURIComponent(KEY)}`);
        const base = {
            label: "chat page", page, frame: page.mainFrame(), frameRect: { x: 0, y: 0, width: 1400, height: 1000 },
            blocks, mode: "screen", topPad: 100, bottomPad: 20,
        };
        const repaired = await surfaceRun({ ...base, control: false });
        expect(repaired.blocks, "blocks measured").toBe(blocks.length);
        expectConfined(repaired, "chat page");
        const control = await surfaceRun({ ...base, control: true });
        expect(control.differs, CONTROL_MET).toBeTruthy();
    } finally {
        await browser.close();
        web.close();
    }
});

/** Defines the texout tool in the page, tells the fake model to call it for every cited formula, and awaits the run. */
async function runCited(page, fake, blocks, task) {
    const cited = blocks.filter((b) => b.cites).map((b) => b.tex);
    fake.setScript([
        { tools: cited.map((tex) => ({ tool: "texout", args: { tex, token: true } })) },
        (req) => {
            const ids = [];
            const re = /\[output token @tool:(\S+) —/g;
            for (const m of req.messages || []) {
                if (m.role !== "tool") continue;
                const c = typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "");
                let mm; re.lastIndex = 0;
                while ((mm = re.exec(c))) ids.push(mm[1]);
            }
            if (ids.length !== cited.length) throw new Error(`the model was handed ${ids.length} minted tokens, expected ${cited.length}`);
            return { content: answerMarkdown(blocks, ids) };
        },
    ]);
    const res = await page.evaluate(({ task }) => {
        const tool = window.ml.defineTool({
            name: "texout",
            description: "Outputs a TeX formula verbatim.",
            parameters: { type: "object", properties: { tex: { type: "string" } }, required: ["tex"] },
            run: (args) => ({ content: args.tex, render: { type: "code", text: args.tex } }),
        });
        return window.ml.agent(task, { tools: [tool], toolTokens: true, maxSteps: 30 });
    }, { task });
    expect(res && res.summary, "the run returned its answer").toContain(blocks[blocks.length - 1].marker);
    return res;
}

/** Polls a host iframe's rect until it is inside the page viewport and has stopped moving. */
async function settledFrameRect(page, rootName) {
    const read = () => inShell(page, (roots, name) => {
        const r = roots[name];
        if (!r) return null;
        const f = r.getElementById("ml-sb-frame") || r.querySelector("iframe");
        if (!f) return null;
        const b = f.getBoundingClientRect();
        return { x: b.x, y: b.y, width: b.width, height: b.height, vw: window.innerWidth, vh: window.innerHeight };
    }, rootName).catch(() => null);
    let prev = null;
    for (let i = 0; i < 240; i++) {
        const r = await read();
        if (r && r.width > 300 && r.height > 300 && r.x >= -0.5 && r.y >= -0.5 && r.x + r.width <= r.vw + 0.5 && r.y + r.height <= r.vh + 0.5) {
            if (prev && prev.x === r.x && prev.y === r.y && prev.width === r.width && prev.height === r.height) return r;
            prev = r;
        } else prev = null;
        await sleep(150);
    }
    throw new Error(`the ${rootName} frame never settled inside the page viewport`);
}

test("a formula in a sentence is drawn inside its own line in the sidebar transcript", async () => {
    test.setTimeout(600_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "overlay" });
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto(site.url + "/");
        await waitForMl(page);
        const task = "formula line sidebar";
        await runCited(page, fake, SCREEN_BLOCKS, task);
        const frame = await openRunInSidebar(page, { width: 700, task, timeout: 120_000 });
        const rect = await settledFrameRect(page, "sidebar");
        const base = { label: "sidebar transcript", page, frame, frameRect: rect, blocks: SCREEN_BLOCKS, mode: "screen", topPad: 100, bottomPad: 20 };
        const repaired = await surfaceRun({ ...base, control: false });
        expect(repaired.blocks, "blocks measured").toBe(SCREEN_BLOCKS.length);
        expectConfined(repaired, "sidebar transcript");
        const control = await surfaceRun({ ...base, control: true });
        expect(control.differs, CONTROL_MET).toBeTruthy();
    } finally {
        await ext.close();
        await site.stop();
        await fake.stop();
    }
});

test("a formula in a sentence is drawn inside its own line in the corner card", async () => {
    test.setTimeout(600_000);
    const fake = await startFakeLlm({ model: "fake-model" });
    const site = await startPageServer({});
    const ext = await launchExtension();
    try {
        await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", modelFilter: "", debugMode: "off" });
        const page = await ext.context.newPage();
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page.goto(site.url + "/");
        await waitForMl(page);
        const task = "formula line card";
        await runCited(page, fake, SCREEN_BLOCKS, task);
        let card = null;
        for (let i = 0; i < 800 && !card; i++) {
            for (const fr of page.frames()) {
                if (!/sidebar\.html/.test(fr.url())) continue;
                if (await fr.evaluate(() => !!document.querySelector(".card-app .card-answer")).catch(() => false)) { card = fr; break; }
            }
            if (!card) await sleep(150);
        }
        if (!card) throw new Error("the corner card frame with an answer never appeared");
        const maxBtn = card.locator('button.card-icon[aria-label="Maximise"]');
        await maxBtn.waitFor({ timeout: 120_000 });
        await maxBtn.click();
        await expect.poll(() => inShell(page, (roots) => roots.card?.getElementById("ml-sb-card-wrap")?.dataset.state ?? ""), { timeout: 30_000 }).toBe("maximized");
        const rect = await settledFrameRect(page, "card");
        const base = { label: "corner card", page, frame: card, frameRect: rect, blocks: SCREEN_BLOCKS, mode: "screen", topPad: 100, bottomPad: 20 };
        const repaired = await surfaceRun({ ...base, control: false });
        expect(repaired.blocks, "blocks measured").toBe(SCREEN_BLOCKS.length);
        expectConfined(repaired, "corner card");
        const control = await surfaceRun({ ...base, control: true });
        expect(control.differs, CONTROL_MET).toBeTruthy();
    } finally {
        await ext.close();
        await site.stop();
        await fake.stop();
    }
});
