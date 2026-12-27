// self-approval-words.tsx — what allowing a site to approve its own actions gives it, written once for the two places that ask: the toolbar popup's confirmation and DevTools Settings'.

/** The sentence under "<site> wants to approve its own actions.", with what it gives in bold. */
export const SelfApprovalWhat = () => (
    <>If you allow this, the site can <strong>run code</strong>, <strong>click and type</strong> on your behalf, run Python with <strong>network access</strong>, fetch pages using <strong>your logins</strong>, and reach addresses on <strong>your machine and local network</strong>, <strong>without asking</strong> you each time. Only allow this for a site you control or fully trust.</>
);
