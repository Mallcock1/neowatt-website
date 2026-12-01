const EMAIL_REGEX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Wording (draft: replace with your own). The same line is shown whether or not the
// address is already on the list, so the form does not reveal who subscribes.
const TEXT = {
  invalid: "Please enter a valid email address.",
  sending: "Submitting...",
  sent: "Thanks. Check your inbox for a link to confirm.",
  // What the form said before confirmation emails existed. Shown only while the sign-up
  // script published in Google is still the old one, which stores the address and sends
  // no email. Remove this, and its branch below, once the new script is published.
  sentNoEmail: "Thanks. We will send updates.",
  failed: "Sorry, that did not go through. Please try again, or email contact@neowatt.co.uk."
};

// Where the visitor came from, when the link that brought them says so (?src=linktree)
const signupSource = () => (new URLSearchParams(window.location.search).get("src") || "site").toLowerCase();

export function bindEmailCaptureForm(formEl, endpointUrl) {
  if (!formEl || !endpointUrl) {
    return;
  }

  const input = formEl.querySelector("#email");
  const status = formEl.querySelector("#form-status");
  const button = formEl.querySelector("button[type='submit']");
  // Hidden from people; a sign-up that has it filled in came from a bot and is dropped
  const trap = formEl.querySelector("[name='website']");

  formEl.addEventListener("submit", (event) => {
    event.preventDefault();

    if (!input || !status || !button) {
      return;
    }

    const show = (text, kind = "") => {
      status.className = `form-status ${kind}`.trim();
      status.textContent = text;
    };

    const email = input.value.trim();
    if (!EMAIL_REGEX.test(email)) {
      show(TEXT.invalid, "error");
      return;
    }

    button.disabled = true;
    show(TEXT.sending);

    // Sent as plain text: a request that simple needs no permission check first, which
    // the sign-up script could not answer, and lets the page read the script's reply
    fetch(endpointUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "subscribe", email, source: signupSource(), website: trap?.value ?? "" })
    })
      .then((response) => response.json())
      .then((reply) => {
        if (reply.result === "ok") {
          show(TEXT.sent, "success");
          input.value = "";
        } else if (reply.result === "success") {
          show(TEXT.sentNoEmail, "success"); // the old script's reply
          input.value = "";
        } else {
          show(reply.message === "invalid email" ? TEXT.invalid : TEXT.failed, "error");
        }
      })
      .catch(() => show(TEXT.failed, "error"))
      .finally(() => {
        button.disabled = false;
      });
  });
}
