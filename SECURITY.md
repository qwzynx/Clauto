# Security Policy

## Supported versions

Clauto has no tagged release yet. Security fixes land on the `main` branch, which is what the installer and `clauto update` install. Once releases start, only the latest one will receive security fixes.

## Reporting a vulnerability

Please report security problems privately by email to **mahan207gh@gmail.com**. Don't open a public issue for them.

Include:
- what you found and where (file, endpoint or command);
- steps to reproduce it, or a proof of concept;
- the impact as you see it;
- your OS, Node version and the Clauto commit you're on (`git rev-parse --short HEAD` in the Clauto folder).

You can expect an acknowledgement within 7 days, and updates as the fix progresses. Once a fix is released, you are welcome to publish your findings. Tell us if you'd like to be credited.

## How Clauto is meant to be run

Clauto controls AI coding tools on your computer. Some of what it does is powerful by design, so it helps to know the trust boundaries:

- **Trusted without a PIN:**
  - this computer (`localhost`);
  - your Tailscale tailnet. A connection counts only when it arrives on the tailnet interface.
- **Local network.** Other devices must enter the PIN once. The connection is plain HTTP, so use it only on networks you trust. **Anyone with the PIN can control Clauto, and that includes running commands on this computer** through project test and run commands and the AI tools. Choose a PIN that isn't easy to guess, at least 6 digits.
- **Never expose Clauto to the internet.** That includes `tailscale funnel`, ngrok, cloudflared and port forwarding. For HTTPS on your phone, use `tailscale serve`, which stays inside your tailnet. **Settings → Access → Phone app** and `clauto phone` set it up for you: only from a trusted address, only as `tailscale serve` (never Funnel), and with a warning if Funnel publishes the address.
- **The in-app terminal** is a shell on this computer, so it asks more than the rest of Clauto. It always opens on this computer. From any other device it is off until you turn it on in **Settings → Access**, and even then it opens only on a tailnet device signed in to the same Tailscale account as this computer, checked with `tailscale whois` on every request. Devices shared into your tailnet, tagged devices, other accounts and PIN sign-ins are refused. Each shell opened from another device notifies you, and turning the switch off ends those shells. Its traffic is plain JSON requests and a server-sent event stream, so the host, same-origin and sign-in checks below apply to every keystroke.
- **Browser protection.** The API accepts only JSON requests from its own origin and from known host names. This keeps web pages you visit from driving Clauto through your browser. If you reach Clauto under another host name, add it to `CLAUTO_ALLOWED_HOSTS`.
- **Autopilot runs AI tools with your permissions** in the project folders you configure. It never pushes unless you allow it per project, and it never force-pushes. Review what it did before you merge.
- **Secrets.** Your Anthropic and OpenAI API keys, if you set them, are stored unencrypted in `clauto.db` in your data folder. It is readable only by your user account on Linux and macOS.
