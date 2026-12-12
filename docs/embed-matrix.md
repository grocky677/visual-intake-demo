# Website embed matrix

The one-line widget is `GET /widget.js`. It reads `data-business="<slug>"`, loads `/api/public/tenants/:slug/widget-config`, and paints a floating **Start Live Video Quote** button inside a shadow root so the host site's CSS cannot restyle it.

```html
<script src="https://YOUR-HOST/widget.js" data-business="your-slug" async></script>
```

## What the button does

| Where it runs | What opens |
| --- | --- |
| Desktop, top-level page | Full-screen drawer iframe on the same page. The iframe is our origin and carries `allow="camera; microphone; autoplay; display-capture; fullscreen"`. |
| Phone (Android, iPhone, iPad) | The call page `/b/:slug` in a new top-level tab. iOS Safari will not reliably hand the camera to a cross-origin iframe. |
| Nested iframe (Wix, GoDaddy, some Squarespace embeds) | Same as mobile: a new top-level tab, because `window.self !== window.top`. |

The script also sends a load ping to `/api/public/tenants/:slug/widget-ping` and `open` / `start` events to `/api/public/tenants/:slug/widget-event`. Those three routes are the only ones with cross-origin `Access-Control-Allow-Origin: *`, and they do not accept credentials.

## Platform notes

| Platform | Install | Camera / mic |
| --- | --- | --- |
| WordPress | Custom HTML block, or the theme footer, with the script tag. | Works on desktop. Phones jump to a new tab. |
| Wix | Settings → Custom Code → Body end. Wix serves the site inside its own frame, so the widget opens a new tab. | Use the new-tab path. Do not rely on an inline Wix HTML iframe for the camera. |
| Squarespace | Settings → Advanced → Code Injection → Footer. | Desktop drawer. Mobile new tab. |
| Shopify | Theme footer (`theme.liquid`) before `</body>`. | Same as a normal site. |
| GoDaddy Website Builder | HTML section or header/footer HTML. The builder often iframes the page. | New tab. |
| Webflow | Project settings → Custom code → Footer. | Desktop drawer. Mobile new tab. |
| Custom HTML | Paste the script tag. | Desktop drawer when the page is top-level. |

## Fallbacks

- **A. Inline iframe** (desktop sites that cannot run the script):

```html
<iframe src="https://YOUR-HOST/b/your-slug" title="Start a video quote" style="width:100%;max-width:420px;height:740px;border:0;border-radius:16px" allow="camera; microphone; autoplay; display-capture" allowfullscreen></iframe>
```

- **B. Direct link:** `https://YOUR-HOST/b/your-slug`
- **C. SVG QR:** `GET /api/public/tenants/:slug/qr.svg` (also shown in the dashboard Embed Kit).

## Headers

Customer pages (`/b/:slug`, `/call/:mode`, `/embed/:mode`) send:

- `Permissions-Policy: camera=(self), microphone=(self), display-capture=(self)`
- `Content-Security-Policy: frame-ancestors …`

While `allowed_origins` is empty (onboarding), `frame-ancestors` is `*`. After the owner saves an origin list, only those origins and `'self'` may embed the page.

The 74px white Photo button, the electrical safety banner, the cedar voice, and the Yes/No recording question are not part of tenant branding. Tenants change the business name, logo, and one accent color.

## Verify an install

1. Open the host page on desktop. The floating button should sit on the left or right.
2. In the owner desk, Embed Kit should say **Installed** with the last origin after the ping.
3. Click the button. Desktop should show the dark call page in a drawer. A phone should open `/b/:slug` in a new tab.
4. The call page must show the Yes/No question with neither selected, and Start stays disabled until one is picked.
5. Start a test call, then confirm the job appears only on that business's desk.
