/**
 * Asking a yes/no question, without the browser's own box.
 *
 * `confirm()` is jarring: it is styled by the operating system, it says
 * "127.0.0.1 says", and the buttons never explain what they do. This is the
 * same question in the page's own clothes, with buttons that name the action.
 *
 * It is an enhancement, not a requirement: anything without <dialog> support
 * falls straight back to `confirm()`, so the question always gets asked.
 */
(() => {
    const supported = typeof HTMLDialogElement === 'function'
        && typeof HTMLDialogElement.prototype.showModal === 'function';

    document.head.insertAdjacentHTML('beforeend', `<style>
    .qask {
        width: min(420px, calc(100vw - 32px));
        padding: 0; border: 0; border-radius: 8px;
        /* The docs palette from docus.css, with the old dark values behind it */
        background: var(--ui-bg, #16161f); color: var(--ui-text-highlighted, #f2f2f7);
        box-shadow: var(--ui-shadow, 0 24px 70px rgba(0, 0, 0, .55)), 0 0 0 1px var(--ui-border-muted, rgba(255, 255, 255, .1));
        font-family: inherit;
    }
    .qask::backdrop { background: var(--ui-scrim, rgba(6, 6, 10, .62)); backdrop-filter: blur(2px); }

    .qask-body { padding: 22px 22px 6px; }
    .qask h2 { margin: 0 0 8px; font-size: 16px; font-weight: 600; }
    .qask p { margin: 0; color: var(--ui-text-muted, #a8a8b8); font-size: 14px; line-height: 1.55; }

    .qask-buttons {
        display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px;
        padding: 18px 22px 20px;
    }
    .qask button {
        font: inherit; font-size: 14px; font-weight: 500; line-height: 20px;
        padding: 6px 12px; border: 0; border-radius: 6px;
        color: var(--ui-on-primary, #fff); background: var(--ui-primary-strong, #9147ff); cursor: pointer;
        transition: background .15s, transform .1s;
    }
    .qask button:hover { background: var(--ui-primary, #a061ff); }
    .qask button:active { transform: translateY(1px); }
    .qask button.quiet { background: var(--ui-bg-elevated, #2b2b38); color: var(--ui-text, #e7e7ef); }
    .qask button.quiet:hover { background: var(--ui-bg-accented, #363646); }
    .qask button.danger { background: #dc2626; color: #fff; }
    .qask button.danger:hover { background: #ef4444; }

    .qask input {
        width: 100%; box-sizing: border-box; margin: 6px 0 10px; padding: 9px 12px; min-height: 40px;
        font: inherit; font-size: 15px; color: inherit;
        background: var(--ui-bg, #16161f); border: 1px solid var(--ui-border-accented, #3f3f46); border-radius: 8px;
    }
    .qask input:focus { outline: none; border-color: var(--ui-primary, #a061ff); box-shadow: 0 0 0 1px var(--ui-primary, #a061ff); }
    .qask .qask-wrong { margin-top: 6px; color: var(--ui-error-text, #ffa2a2); }
    .qask .qask-wrong:empty { display: none; }

    /* The setup, Admin panel, and Stats pages: the shapes docus.css gives them. */
    .qf-home .qask { border-radius: 28px; box-shadow: var(--ui-shadow); }
    .qf-home .qask-body { padding: 28px 28px 6px; }
    .qf-home .qask h2 { font-size: 26px; line-height: 1.1; font-weight: 700; letter-spacing: -.03em; }
    .qf-home .qask p { font-size: 16.5px; line-height: 1.5; }
    .qf-home .qask-buttons { padding: 20px 28px 26px; }
    .qf-home .qask button { padding: 10px 20px; border-radius: 999px; font-size: 16px; font-weight: 600; }
    .qf-home .qask input { padding: 11px 16px; border: 0; border-radius: 14px; font-size: 16px; background: var(--ui-bg-elevated); }

    /* Opening from nothing, so it does not simply blink into existence. */
    .qask[open] { animation: qask-in .16s ease-out; }
    @keyframes qask-in {
        from { opacity: 0; transform: translateY(6px) scale(.985); }
        to { opacity: 1; transform: none; }
    }
    @media (prefers-reduced-motion: reduce) { .qask[open] { animation: none; } }
    </style>`);

    /**
     * Asks the question and resolves to true when the answer is yes.
     *
     * `confirm` names the thing that will happen ("Discard changes"), because
     * a button called OK next to a question about losing work is no help.
     */
    window.askConfirm = function askConfirm(message, options = {}) {
        const { title = '', confirm = 'Yes', cancel = 'Cancel', danger = false } = options;

        if (!supported) {
            return Promise.resolve(window.confirm(title ? `${title}\n\n${message}` : message));
        }

        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.className = 'qask';

            const body = document.createElement('div');
            body.className = 'qask-body';

            if (title) {
                const heading = document.createElement('h2');
                heading.textContent = title;
                body.appendChild(heading);
            }

            const text = document.createElement('p');
            text.textContent = message;
            body.appendChild(text);

            const buttons = document.createElement('div');
            buttons.className = 'qask-buttons';

            const no = document.createElement('button');
            no.type = 'button';
            no.className = 'quiet';
            no.textContent = cancel;

            const yes = document.createElement('button');
            yes.type = 'button';
            if (danger) yes.className = 'danger';
            yes.textContent = confirm;

            buttons.append(no, yes);
            dialog.append(body, buttons);
            document.body.appendChild(dialog);

            let answer = false;
            no.addEventListener('click', () => dialog.close());
            yes.addEventListener('click', () => { answer = true; dialog.close(); });

            // Escape and clicking outside both mean no, the safe answer.
            dialog.addEventListener('click', event => {
                if (event.target === dialog) dialog.close();
            });

            dialog.addEventListener('close', () => {
                dialog.remove();
                resolve(answer);
            });

            dialog.showModal();
            // The cautious button is the one under your finger.
            no.focus();
        });
    };

    /**
     * The same question with more than one way to say yes. Resolves to the
     * chosen `value`, or null for cancel, Escape and clicking outside.
     *
     * `choices` run left to right after Cancel, each `{ value, label, danger }`.
     */
    window.askChoice = function askChoice(message, options = {}) {
        const { title = '', choices = [], cancel = 'Cancel' } = options;

        if (!supported) {
            // One confirm() per choice, in order - clumsy, but every choice
            // stays reachable and canceling all of them still means no.
            for (const choice of choices) {
                if (window.confirm(`${title ? title + '\n\n' : ''}${message}\n\nOK: ${choice.label}`)) {
                    return Promise.resolve(choice.value);
                }
            }
            return Promise.resolve(null);
        }

        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.className = 'qask';

            const body = document.createElement('div');
            body.className = 'qask-body';

            if (title) {
                const heading = document.createElement('h2');
                heading.textContent = title;
                body.appendChild(heading);
            }

            const text = document.createElement('p');
            text.textContent = message;
            body.appendChild(text);

            const buttons = document.createElement('div');
            buttons.className = 'qask-buttons';

            let answer = null;

            const no = document.createElement('button');
            no.type = 'button';
            no.className = 'quiet';
            no.textContent = cancel;
            no.addEventListener('click', () => dialog.close());
            buttons.appendChild(no);

            for (const choice of choices) {
                const button = document.createElement('button');
                button.type = 'button';
                if (choice.danger) button.className = 'danger';
                button.textContent = choice.label;
                button.addEventListener('click', () => { answer = choice.value; dialog.close(); });
                buttons.appendChild(button);
            }

            dialog.append(body, buttons);
            document.body.appendChild(dialog);

            dialog.addEventListener('click', event => {
                if (event.target === dialog) dialog.close();
            });

            dialog.addEventListener('close', () => {
                dialog.remove();
                resolve(answer);
            });

            dialog.showModal();
            no.focus();
        });
    };

    /**
     * Asks for a line of text. Resolves to it, trimmed, or null for cancel,
     * Escape, and clicking outside.
     *
     * `check` is given what was typed and answers with what is wrong with it,
     * or nothing. The question stays open until the answer is a good one.
     */
    window.askText = function askText(message, options = {}) {
        const { title = '', value = '', confirm = 'OK', cancel = 'Cancel', max = 200, check = () => '' } = options;

        if (!supported) {
            let text = value;
            let problem = '';
            for (;;) {
                text = window.prompt([title, problem || message].filter(Boolean).join('\n\n'), text);
                if (text === null) return Promise.resolve(null);
                text = text.trim().slice(0, max);
                problem = text ? check(text) : 'It needs a name.';
                if (!problem) return Promise.resolve(text);
            }
        }

        return new Promise(resolve => {
            const dialog = document.createElement('dialog');
            dialog.className = 'qask';
            const form = document.createElement('form');
            form.noValidate = true;

            const body = document.createElement('div');
            body.className = 'qask-body';

            const input = document.createElement('input');
            input.type = 'text';
            input.maxLength = max;
            input.value = value;
            input.autocomplete = 'off';
            input.setAttribute('aria-label', title || message);

            if (title) {
                const heading = document.createElement('h2');
                heading.textContent = title;
                body.append(heading);
            }

            const text = document.createElement('p');
            text.textContent = message;
            const wrong = document.createElement('p');
            wrong.className = 'qask-wrong';
            wrong.setAttribute('role', 'alert');
            body.append(input, text, wrong);

            const buttons = document.createElement('div');
            buttons.className = 'qask-buttons';
            const no = document.createElement('button');
            no.type = 'button';
            no.className = 'quiet';
            no.textContent = cancel;
            const yes = document.createElement('button');
            yes.type = 'submit';
            yes.textContent = confirm;
            buttons.append(no, yes);

            form.append(body, buttons);
            dialog.append(form);
            document.body.appendChild(dialog);

            let answer = null;
            no.addEventListener('click', () => dialog.close());
            input.addEventListener('input', () => { wrong.textContent = ''; });
            form.addEventListener('submit', event => {
                event.preventDefault();
                const typed = input.value.trim();
                const problem = typed ? check(typed) : 'It needs a name.';
                if (problem) {
                    wrong.textContent = problem;
                    input.focus();
                    return;
                }
                answer = typed;
                dialog.close();
            });

            // From the press, not the click: selecting the text and letting go
            // outside the box is a click on what is behind it.
            dialog.addEventListener('pointerdown', event => {
                if (event.target === dialog) dialog.close();
            });
            dialog.addEventListener('close', () => {
                dialog.remove();
                resolve(answer);
            });

            dialog.showModal();
            input.focus();
            input.select();
        });
    };
})();
