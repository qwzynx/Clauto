# Security Policy

## Supported versions

Only the latest release of Clauto receives security fixes. Update with `clauto update`.

## Reporting a vulnerability

Please report security problems privately by email to **mahan207gh@gmail.com**. Don't open a public issue for them.

Include:
- what you found and where (file, endpoint or command);
- steps to reproduce it, or a proof of concept;
- the impact as you see it;
- your OS, Node version and Clauto version (`clauto status`).

You can expect an acknowledgement within 7 days, and updates as the fix progresses. Once a fix is released, you are welcome to publish your findings. Tell us if you'd like to be credited.

## How Clauto is meant to be run

Clauto controls AI coding tools on your computer. Some of what it does is powerful by design, so it helps to know the trust boundaries:

- **Trusted without a PIN:**
  - this computer (`localhost`);
  - your Tailscale tailnet. A connection counts only when it arrives on the tailnet interface.
- **Local network.** Other devices must enter the PIN once. The connection is plain HTTP, so use it only on networks you trust. **Anyone with the PIN can control Clauto, and that includes running commands on this computer** through project test and run commands and the AI tools. Choose a PIN that isn't easy to guess, at least 6 digits.
- **Never expose Clauto to the internet.** That includes `tailscale funnel`, ngrok, cloudflared and port forwarding. For HTTPS on your phone, use `tailscale serve`, which stays inside your tailnet.
- **Browser protection.** The API accepts only JSON requests from its own origin and from known host names. This keeps web pages you visit from driving Clauto through your browser. If you reach Clauto under another host name, add it to `CLAUTO_ALLOWED_HOSTS`.
- **Autopilot runs AI tools with your permissions** in the project folders you configure. It never pushes unless you allow it per project, and it never force-pushes. Review what it did before you merge.
- **Secrets.** Your Anthropic and OpenAI API keys, if you set them, are stored unencrypted in `clauto.db` in your data folder. It is readable only by your user account on Linux and macOS.
