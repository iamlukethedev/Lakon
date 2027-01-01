# Security

Lakon is experimental. Don't use it for anything where a mistake would hurt someone until you have reviewed the generated code and the runtime yourself.

## Report a problem

Use "Report a vulnerability" on this repository's Security tab. Please don't open a public issue for it.

## What is protected

- Every API says who may call it, and the server checks the role on each request.
- Changing a person's email, by whom or by what flow, ends every session of theirs, the one that made the change too, and every code on its way. A password then has to be confirmed again by a code at the new address. The old address is sent a notice, at most 3 a day to one address (`lakon seed` sends none). A mistyped new address locks the person out until someone corrects the row.
- Sign-in uses an 8-digit emailed code, tied to the device that asked for it, that expires, with a limit on wrong guesses. An app may also allow passwords: see below.
- Inputs are checked against their types and rules before any of your steps run. Database values are never put into SQL text. Text with more than 32 combining marks in a row is refused, since sorting out a long run takes time that grows with its square.
- Sign-in requests hold 16,000 bytes at most, and an address whose requests keep failing their checks (30 in ten minutes) is turned away for a while.
- Development mode prints codes in the terminal and only listens on your computer unless you ask otherwise.
- Another website cannot use its readers' browsers to change anything. For every `/_api` request but `GET` and `HEAD`, an origin listed in `cors` passes; otherwise a request the browser says is from another site is refused (`Sec-Fetch-Site: cross-site` or `same-site`, or, without that header's `same-origin`, an `Origin` whose host is not `Host`; `Origin: null` counts). A request with neither header, from a phone or a program, passes. This stops browsers, not programs: anyone can call an `allow anyone` API directly.

## Passwords

Off unless the type of who signs in has a `Password` field.

A username account uses only a password and has no email recovery. Anyone who sets that password can sign in. Use trusted provisioning and protect initial passwords. Both `username: Text` and `username: Email` are fixed, case-insensitive identifiers of up to 100 characters. The latter checks email syntax only. It provides no proof of mailbox ownership. Never use it to authorise access based on a domain or to send private information.

Before changing a username field from Text to Email, check existing rows. Invalid names can prevent startup. Older mixed-case values keep their spelling, while new email values are lowercased. Use `user.id` for ownership checks.

- Stored as scrypt (N=32768, r=8, p=3, a salt each) in their own table, never in the person's row, and never returned, logged or emailed. At least 8 characters, at most 200; common ones and the person's own email are refused. A space is part of a password.
- For `email: Email` accounts, mailbox verification is required. The first sign-in asks for one, and only the sign-in that was started with the password confirms it. Any other first code deletes it, so someone who registers your address first loses it when you sign in by code.
- For these verified email accounts, a password given to a new person by someone who is signed in, such as a manager, signs nobody in by itself. With the first code the person has to choose another, so whoever set it cannot use it afterwards. Someone who registers without being signed in keeps the one they chose: if you sign in with a password that somebody else gave you that way, change it.
- A wrong password, an unknown address and an unconfirmed password get the same answer in about the same time.
- Wrong passwords are counted apart from codes, in the database: per network (20 in 10 minutes, 200 a day), per network and address (5 in 15 minutes) and per address (10 an hour, 30 a day, and 3 more an hour, 10 a day, for networks that have tried none that day). A network the person has signed in from has its own allowance instead of the per-address ones. All sign-ins by password from a network, right ones too, are held to 100 in 10 minutes and 1,000 a day. Others on the same network can use that up; emailed codes still work.
- A username app can opt into an account-wide lock with `lock 10m "Wait ten minutes."`. Five consecutive wrong passwords within the last day start the wait. Success clears the streak. The fifth failure returns the usual sign-in error. Further attempts during the wait return the configured message and do not restart the clock. The key is the case-insensitive username, even if missing or recreated. Checks in progress reserve places for up to ten minutes.
- With this option the network totals stay in force. The account shares 10 wrong guesses per hour and 30 per day across **all** networks. These can keep an account blocked after a wait. The per-network/account limit and special allowances for known or fresh networks are replaced. This means a single network may get another five tries sooner with a short wait. Anyone who knows the username can also temporarily block its owner on every network. Leave the option off if these trade-offs are unsuitable.
- Two passwords are hashed at once. One network has at most two in line or being hashed; up to 24 more of its requests wait aside, 200 in all. Signing in and registering wait in separate lines, which take turns, as do the networks in each; a line holds 64, past which the answer is 503. Many networks together can still delay sign-in. Put a proxy that limits requests in front.
- **Behind a reverse proxy set `LAKON_TRUST_PROXY=1`**, or everyone behind it is one network and shares every limit above: twenty wrong passwords from anyone then stop password sign-in for all of them. The log says once when a forwarded header arrives and it is not set. Never set it without a proxy.
- A new password is set only with an emailed code. It ends every other session and code, and emails the person.
- Removing a person deletes the password. Turning the option off deletes every stored password when the server next starts, and overwrites them in the file. A `password` field of text that stored rows still hold is removed from them when the field becomes a `Password`.
- Known and accepted:
  - An open register API shows whether an address is taken.
  - An old backup brings old passwords back.
  - Many wrong guesses can block password sign-in to an address from new networks for up to a day. Emailed codes go on working.
  - There is no check against leaked-password lists beyond a short list, and no second factor.
  - What a `password` text field held before may remain in backups and in unused space of the database file.

## The web app

- In a browser the sign-in token is in an `HttpOnly`, `SameSite=Strict` cookie, so page scripts cannot read it. The cookie is `Secure` and `__Host-` except on `localhost`. Phones keep the token in secure storage and send it as `Authorization`.
- The server reads the cookie only on a request with `X-Lakon-Client: web` and no `Authorization`. A page on another address cannot send that header: the browser first asks the server, which does not allow it, whatever `cors` lists.
- A change made with the cookie must also say it came from the server's own address (`Sec-Fetch-Site: same-origin`, or else an `Origin` equal to `Host`). A reverse proxy must pass `Host` on as the browser sent it.
- Pages are sent with a content security policy that runs only the app's own scripts and talks only to its own server, and cannot be framed. Images may come from any `https:` address.
- A script injected into the page could still act as the signed-in person while the page is open. It cannot take the token away.

- Pages of a site and the web app may load images from any `https:` address. Markdown written by strangers can therefore hold a picture on their own server, and whoever reads the page tells that server their IP address, browser and the time. No page address is sent with it. If that matters, do not draw strangers' text as Markdown.

## Photos

- Only a signed-in person can upload. An attempt is counted, and its bytes set aside, before any of the body is read: one upload at a time for each person, about 64 MB in all, 30 pictures an hour, 100 MB stored for each person and 1 GB in all. Copying a stored picture counts for, and is kept against, whoever asks. Each picture is at most 3 MB and 2,560 px a side, and the rest of the body is held to the limit of any other. A form with two pictures counts as two, the second once the body is read.
- The server takes JPEG only, as strict base64, and stores a copy rebuilt from the parts a picture needs, so EXIF (which can say where it was taken), comments, a colour profile over 8 KB and anything after the end are not kept. It does not decode the pixels: a damaged picture can be stored, and is shown as whatever the viewer's device makes of it.
- A private photo link expires within 8 hours. It requires a current sign-in for the account that received it. The API decides who receives links, so filter rows by owner or role before returning them. Changing a row’s permissions alone does not cancel a link already issued to that account. Deleting the photo does. A `public` one has a link that lasts until the picture is removed or the type stops saying `public`. Links are not written to the log.
- Who may see a row's link is decided by your `allow` and `require` lines. The build refuses a picture not marked `public` in anything an `allow anyone` api, a `public` screen or a page would send or show.
- Removing a picture overwrites its bytes in the database and empties the write-ahead log. Earlier backups still hold it.
- The server does not check what a picture shows. Where people you do not know can upload, give someone a way to remove one.

## Public sites

- A page is drawn as nobody in particular: it is given no request and no user, and can only call APIs that `allow anyone`. A page that would read `ctx.visitor` fails.
- Text is escaped, addresses are checked, and the content security policy allows no inline script or style.
- A stored value is kept from taking pages down. Text that is not well formed is refused. A value that cannot be part of an address leaves out that link or turns off that button. A date or `range` past its limit is drawn as nothing or cut. A view or list row whose drawing fails is left out. A row written by something else that the types cannot read is left out of every list, and a start refuses it, naming it. Each says so in the log (a page's once per kind an hour, the first 100 unreadable rows once each); in development, pages also say what they left out of their drawing, though not which rows are unreadable. **This can hide a mistake of your own from a visitor's page: read the log.** What is worked out outside a list row, such as a page's `title` or a text that is not in a list, still fails the page.
- A page draws at most 5,000 list rows and bars, 1,000 in a list inside a row, 500 choices from data, and about 5,000,000 characters of rows, bars and choices (1,000,000 for one select); the rest is left out, with a line in the log. Where visitors write what is drawn, enough of it can push later rows off a page.
- One Markdown text makes a bounded page: past 20,000 blocks, cells and marks the rest is shown as plain words.
- Files in the site's `public` folder are served in a sandbox that runs no script. Files whose names start with a dot or `id_`, databases (`.db`, `.sqlite`, `.sqlite3` and their `-wal`, `-shm`, `-journal`), `.secret`, `.bak`, `.pem`, `.key`, `.p12`, `.pfx` and `.sql` files, and copies ending `~`, are never served.
- **An app's `files/` folder is open to anyone**, signed in or not, like a site's `public` folder: put nothing there that is not for everyone.
- A link with a user name or password in its address is not drawn.
- Large pages that readers have not yet taken are held up to 128,000,000 bytes in all; past that, a large page answers 503, and a reader who takes nothing for a minute is dropped. So some 26 readers of a 5 MB page who take nothing can have others turned away from large pages for that minute. API replies and files are not counted.
- The database is made readable by its owner only (mode 600), and one that others can read is closed to them at the start. Not on Windows.
- A form posted without scripts is accepted only when the browser says it came from a page of this site, only as `application/x-www-form-urlencoded`, only for a `POST` API that `allow anyone`, and always as a caller who is not signed in: cookies and tokens sent with it are ignored.

## The secret

It signs sign-in tokens and keys `ctx.visitor`. It is `LAKON_SECRET` (32 characters or more) when that is set; one that is set and too short stops the start. When it is not set, the server makes one: 64 random hex characters in `<database>.secret` beside the database (`app.db.secret`), mode 600, at the start of an app with sign-in, or the first time `ctx.visitor` is read. Nothing else makes the file. A file that is empty, too short, a link, or readable by group or others stops the start with a message saying how to fix it (the permission check is skipped on Windows). One line in the log says where it is, never what. A database in memory keeps its secret in memory. Development mode makes none itself.

- **Whoever has the file can sign in as anyone**, by making tokens, and with the database too can test whether a value in it came from a given address and browser.
- **Losing it signs everybody out**, and lets every visitor vote once more.
- A copy or backup of the folder now holds both the data and the secret. For a real deployment set `LAKON_SECRET` from the host's secret store, so that no file holds it, and keep `*.db*` and `*.secret` out of version control and images.

The visitor salt is a different thing: it is stored in the database, is useless without the secret, and is replaced every 180 days.

## One vote each: `ctx.visitor`

Under `allow anyone`, `ctx.visitor` is 32 characters that stay the same for one address and browser. It is an HMAC-SHA-256, keyed by the secret above, of a random salt, the caller's address (an IPv6 address by its /56 network) and the browser's `user-agent` without its version numbers.

- **What is stored.** One row, `lk_visitor`: the salt and when it was made. Your own tables hold whatever values your code writes, such as a vote's `by`. For `visitor`, neither the address nor the browser is stored or logged. (Sign-in keeps its own records of addresses, for its limits.)
- **For how long.** A salt lasts 180 days. So a value stays the same for up to 180 days, and a vote made shortly before the salt changes holds only until then. After the change, the old salt is overwritten and the write-ahead log emptied, so not even the secret links an old value to anyone; if another connection is reading at that moment, the log can hold it until it is next emptied. Copies of the database made earlier still hold the old salt. The values your code stored stay until your code removes them.
- **What the database alone gives away.** Nothing about the address: without the secret, trying every address finds no match. Someone with both the database and the secret can test whether a value came from a given address and browser, until the salt changes.
- **What it is not.** People behind one address with the same kind of browser count as one, and someone who changes address or browser counts as new. It discourages repeat votes; it does not prevent them.
- Behind a proxy set `LAKON_TRUST_PROXY=1`, or everyone behind it with the same kind of browser is one visitor. Never set it without a proxy: callers could then make up their address.
- In development mode, without `LAKON_SECRET`, a temporary secret is used. A server started with `createApp` alone, without one, cannot read `ctx.visitor`.

## Known limits

- A page is drawn on the one thread that answers everything, and kept until a table it read changes. So its cost is paid again after each write, and everyone waits meanwhile. Measured on an 18-core Mac: a page at its limits, 5 MB, takes about 0.2 s; a list filtered from 100,000 rows about 0.2 s; a list sorted by a count over another table, 3,000 rows by 10,000, about 0.02 s. A `where` inside a list or sort that compares no field with `==` (or compares dates) still reads the whole table for each row, so its cost grows with the product of the two. Reads are not rate limited. Past a few thousand rows, limit what a page reads, and put a cache or a rate limit in front.
- Rate limits cover sign-in and, for callers not signed in, `allow anyone` writes (by default 60 a minute and 600 an hour for one address at one api, 180 and 1800 at all of them, and 1,800 a minute and 30,000 an hour for everyone together). That total exists so that no number of callers can write without end, and it means that enough addresses can use it up and turn everyone else away until it refills. Reads are not limited, and the limits are per server process. Put the server behind a proxy that limits the rest.
- The server speaks HTTP. Put TLS in front of it, and set `LAKON_TRUST_PROXY=1` behind a reverse proxy, or all callers share one limit for signing in. Without it a browser drops the cookie, so web sign-in does not last past `localhost`.
- A custom email sender can reveal, through response time, whether an address has an account. The built-in webhook doesn't measurably do so.
- A flood of requests can delay someone's first sign-in.
- Emails and calls to other services are sent at least once, so a crash at the wrong moment can repeat one.
- Workflow history and unsent emails are stored in plain text for 30 days.
- Rules about whose data someone may see are yours to write: `allow member` lets every member call the API. Use `require item.owner == user.id`.
