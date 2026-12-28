# Sign-in and roles

Cluub has sessions, password hashing and role guards built in. Your app owns its users: they are ordinary models in a store, so you decide what a user is and how people register.

## The pieces

| Piece | What it does |
|---|---|
| `hashPassword(p)`, `checkPassword(p, hash)` | Store a salted PBKDF2 hash, never the password. |
| `sign in account`, `sign out` | Start or end the session of the current request. |
| `user` | The signed-in user (`{id, role}`) or `nothing`, in services and apis. |
| `for signed in`, `for role "admin"` | Guard an api or a route: 401 without a session, 403 with the wrong role. |

## A complete example

```cluub
model Account
  email: email, required
  passwordHash: text
  role: text = "user"

store Accounts holds Account saved in sqlite "storage/app.db"

service AuthService
  uses Accounts
  action register(email: email, password: text) -> text
    require password.count >= 10, "Use at least 10 characters"
    require Accounts.where(a => a.email is email).count is 0, "That email is already registered"
    let account = Accounts.add(Account(email: email, passwordHash: hashPassword(password)))
    sign in account
    return account.email
  action login(email: email, password: text) -> text
    let found = Accounts.where(a => a.email is email).first
    require found is not nothing, "Wrong email or password"
    require checkPassword(password, found.passwordHash), "Wrong email or password"
    sign in found
    return found.email
  action me() -> text
    require user is not nothing, "Please sign in"
    return Accounts.get(user.id).email

api AuthApi at "/api/auth"
  uses AuthService
  post register at "/register" with email: email, password: text
    return AuthService.register(email, password)
  post login at "/login" with email: email, password: text
    return AuthService.login(email, password)
  post logout at "/logout"
    sign out
  get me at "/me" for signed in
    return AuthService.me()

api AdminApi at "/api/admin" for role "admin"
  uses AuthService
  get ping at "/"
    return "pong"
```

Return only what pages need: here the email, never the stored hash.

## Sessions

* After `sign in`, the response sets a `cluub_session` cookie: `HttpOnly` (scripts can't read it), `SameSite=Lax` (not sent on cross-site posts), `Secure` behind HTTPS, valid for 7 days. Pages need no code: the browser sends it with every api call.
* The cookie holds the user's `id` and `role` and an HMAC-SHA256 signature made with **`CLUUB_SECRET`**. A changed cookie is rejected as not signed in.
* Set `CLUUB_SECRET` to at least 32 random characters in `.env` or the environment. `cluub start` refuses to start an app that signs users in without it; `cluub dev` makes up a temporary one, kept while `cluub dev` runs (also across the server restarts after a backend edit), so sign-ins end when you stop it.

```bash
node -e "console.log(crypto.randomBytes(32).toString('hex'))"
```

* A role is read when the user signs in. After changing someone's role, they get the new one at their next sign-in.

## Testing

```cluub
test "admins only"
  let boss = Accounts.add(Account(email: "boss@example.com", role: "admin"))
  expect AdminApi.ping() fails with "sign in"
  sign in boss
  expect AdminApi.ping() is "pong"
```

`sign in` in a test makes the rest of the test act as that user. `request` calls keep the session too, so you can test a real register, login and logout flow.

## Sign in with Google or GitHub

Add an `oauth` route to your auth api. The body runs once the provider has confirmed who the visitor is, with their details in `profile`:

```cluub
model Account
  email: text
  name: text
  googleId: text
  role: text = "user"

store Accounts holds Account saved in sqlite "storage/app.db"

service AuthService
  uses Accounts
  action withGoogle(id: text, email: text, name: text) -> Account
    let found = Accounts.where(a => a.googleId is id).first
    if found is not nothing
      sign in found
      return found
    let account = Accounts.add(Account(email: email, name: name, googleId: id))
    sign in account
    return account

api AuthApi at "/api/auth"
  uses AuthService
  oauth google at "/google" then go to "/account"
    AuthService.withGoogle(profile.id, profile.email, profile.name)
```

Then link to it from a page: `link "Sign in with Google" to "/api/auth/google"`. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and, in production, `CLUUB_URL` in the environment; see [Sign-in with Google and GitHub](/reference/api#sign-in-with-google-and-github) for setting up the OAuth app. GitHub works the same with `oauth github at "/github"` and `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`. For company accounts use `oauth microsoft` (with `MICROSOFT_TENANT` set to your directory) or `oauth okta` (with `OKTA_ISSUER`); see [Microsoft and Okta](/reference/api#microsoft-and-okta).

Test it without a real provider:

<!-- demo with=AuthApi
{{example}}
-->
```text
test "Google sign-in creates one account"
  sign in with google as {id: "g-1", email: "ada@example.com", name: "Ada"}
  sign in with google as {id: "g-1", email: "ada@example.com", name: "Ada"}
  expect Accounts.count() is 1
```

## SAML single sign-on

Companies often sign their staff in through a SAML 2.0 identity provider (Okta, Microsoft Entra ID, Keycloak, Google Workspace, ADFS). Add an `oauth saml` route; it works like the others, and `profile.id` is the user's NameID:

```cluub
model Member
  email: text
  name: text
  ssoId: text
  department: text

store Members holds Member saved in sqlite "storage/app.db"

service SsoService
  uses Members
  action signInWith(id: text, email: text, name: text, department: text) -> Member
    let found = Members.where(m => m.ssoId is id).first
    if found is not nothing
      sign in found
      return found
    let member = Members.add(Member(email: email, name: name, ssoId: id, department: department))
    sign in member
    return member

api SsoApi at "/api/sso"
  uses SsoService
  oauth saml at "/saml" then go to "/account"
    SsoService.signInWith(profile.id, profile.email, profile.name, profile.attributes.department)
```

Link to `/api/sso/saml` from the sign-in page. The app has three addresses: `/api/sso/saml` (starts the sign-in), `/api/sso/saml/callback` (the **ACS URL**, where the identity provider posts its answer) and `/api/sso/saml/metadata` (the app's metadata, which most providers can import).

Set these in `.env` or the environment, never in code:

| Variable | Value |
|---|---|
| `CLUUB_URL` | your public address, such as `https://shop.example.com` (required in production) |
| `SAML_IDP_SSO_URL` | the provider's single sign-on URL |
| `SAML_IDP_CERT` | the provider's signing certificate (PEM, or the base64 text from its metadata) |
| `SAML_IDP_ENTITY_ID` | the provider's entity id / issuer (recommended) |
| `SAML_SP_ENTITY_ID` | optional: the app's entity id, by default `https://shop.example.com/api/sso/saml/metadata` |

In the identity provider, create a SAML app with the **ACS URL** `https://shop.example.com/api/sso/saml/callback` and the **entity id / audience** `https://shop.example.com/api/sso/saml/metadata`, signed responses or assertions with RSA-SHA256, and no encryption:

* **Okta:** Applications → Create App Integration → SAML 2.0. "Single sign-on URL" is the ACS URL, "Audience URI (SP Entity ID)" the entity id, "Name ID format" EmailAddress. Add attribute statements such as `email`, `firstName`, `lastName`. Then from **View SAML setup instructions** copy the "Identity Provider Single Sign-On URL" to `SAML_IDP_SSO_URL`, the "Identity Provider Issuer" to `SAML_IDP_ENTITY_ID` and the X.509 certificate to `SAML_IDP_CERT`.
* **Microsoft Entra ID:** Enterprise applications → New application → Create your own → Non-gallery, then Single sign-on → SAML. "Identifier (Entity ID)" is the entity id, "Reply URL (ACS URL)" the ACS URL. From "SAML Certificates" download **Certificate (Base64)** for `SAML_IDP_CERT`; from "Set up" copy the **Login URL** to `SAML_IDP_SSO_URL` and the **Microsoft Entra Identifier** to `SAML_IDP_ENTITY_ID`. Entra sends the email in the `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` attribute and the name in `.../identity/claims/displayname`; Cluub reads both.
* **Keycloak:** Clients → Create client → SAML, with "Client ID" set to the entity id and "Valid redirect URIs" / "Assertion Consumer Service POST Binding URL" set to the ACS URL. On the client's **Keys** tab turn **Client signature required** off; under **Signature and Encryption** keep "Sign documents" or "Sign assertions" on (RSA_SHA256, exclusive canonicalization) and encryption off. Add mappers (User Property → `email`, `firstName`, `lastName`). `SAML_IDP_SSO_URL` is `https://keycloak.example.com/realms/<realm>/protocol/saml`, `SAML_IDP_ENTITY_ID` is `https://keycloak.example.com/realms/<realm>`, and the certificate is in `/realms/<realm>/protocol/saml/descriptor`.

Every answer is checked before your route body runs: the signature against `SAML_IDP_CERT`, the audience, the addresses, the times, the request it answers and replays. A refused answer sends the visitor to the `then go to` path with `?signin=failed`, and the server log says why. Encrypted assertions, sign-ins started at the identity provider and single logout are not supported yet; see [SAML single sign-on](/reference/api#saml-single-sign-on) for the details.

Test it like the others:

<!-- demo with=SsoApi
{{example}}
-->
```text
test "SAML sign-in keeps the department"
  sign in with saml as {id: "ada@contoso.com", email: "ada@contoso.com", name: "Ada", attributes: {department: "Ops"}}
  expect Members.all().first.department is "Ops"
```

## Password reset

Send a link with a signed token, and accept a new password only with a valid one:

```cluub
model Account
  email: email, required
  passwordHash: text

store Accounts holds Account saved in sqlite "storage/app.db"
  unique on email

service PasswordService
  uses Accounts
  action requestReset(email: email)
    let account = Accounts.where(a => a.email is email).first
    if account is not nothing
      let token = makeToken("reset", account.id, 30, account.passwordHash)
      send email to account.email, subject "Reset your password", text "Open {appUrl}/reset/{token} within 30 minutes."
  action resetPassword(token: text, password: text)
    let account = Accounts.find(tokenId(token))
    require account is not nothing and checkToken(token, "reset", account.passwordHash) is account.id, "This link has expired. Ask for a new one."
    Accounts.update(account.id, {passwordHash: hashPassword(password)})
```

The token lasts 30 minutes and works once, because it is bound to the old password hash. `requestReset` sends nothing for unknown addresses, so nobody can test which emails have accounts. In production set `CLUUB_URL`, so the link always points at your site (a server that uses `appUrl` refuses to start without it). The page at `/reset/{token}` reads the token from its path and calls an api route for `resetPassword`. Email setup: [`send email`](/reference/statements#send-email).

## Protecting pages

Put the same guards on a page so visitors who can't use it never see it:

```cluub
page Admin at "/admin" for role "admin"
  uses AdminApi
  view
    heading "Admin"

page Account at "/account" for signed in else go to "/login"
  view
    heading "Your account"
```

A visitor who isn't signed in goes to `/login` (or sees "Please sign in" when there is no `else go to`); a signed-in user with another role sees "Not allowed". The page guard is for convenience: the api guard is what protects the data, so keep both. See [page guards](/reference/page#guards).

## Data permissions

Route guards decide who may call an api. `allow` lines on a store decide which items each user may read, add, change and remove, and the server checks them on every store call, whichever route got there:

```cluub
model Invoice
  ownerId: text
  total: number

store Invoices holds Invoice
  allow read when item.ownerId is user.id or user.role is "admin"
  allow add when user is not nothing
  allow update, remove when item.ownerId is user.id
```

Other users' invoices are left out of `all`, `where`, `list` and `count`, and `get` answers "not found" for them; a refused change fails with 403. Keep both: a guard on the api route (`for signed in`) and permissions on the store. See [store permissions](/reference/store#permissions).

## Not there yet

* Encrypted SAML assertions, SAML single logout and sign-ins started at the identity provider, and a separate, stricter limit for the login route (`rateLimit` in `app.clb` covers every api route; for a tighter login limit use your proxy).

## See also

* [Security](/guide/security)
* [api guards](/reference/api#guards-for-signed-in-for-role)
* [Built-ins: hashPassword, checkPassword, user](/reference/builtins#hashpassword-p-and-checkpassword-p-hash)
