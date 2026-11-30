# Using npm packages

## Problem

You need something the npm ecosystem already does well, such as making URL slugs, formatting dates or parsing Markdown, and you don't want to rewrite it. You also don't want an untyped `any` leaking into your services.

## Solution

Wrap the package in a **client** with typed `extern` functions. The client is the only place npm code can enter your app, so the rest of the code stays typed and testable.

```bash
npm install slugify
```

```cluub
model Post
  title: text, required
  slug: text

store Posts holds Post

client Text
  about "URL slugs from the slugify package"
  import slugify from npm "slugify"
  extern slugify(value: text, options: any?) -> text

service PostService
  uses Posts, Text
  action create(title: text) -> Post
    about "Save a post with a URL-safe slug"
    let slug = Text.slugify(title, {lower: true, strict: true})
    return Posts.add(Post(title: title, slug: slug))

api PostApi at "/api/posts"
  uses PostService
  post create at "/" with title: text
    return PostService.create(title)
```

## How it works

* **`import slugify from npm "slugify"`** loads the package on the server. Only a client may do this; anywhere else is a layer error (**E201**).
* **`extern slugify(value: text, options: any?) -> text`** is the typed surface your services see. The compiler checks every call (`Text.slugify(1, 2, 3)` is **E108**). At runtime the arguments are validated before the call and the result after it.
* **`cluub build`** writes `dist/npm.mjs` with a real `import * as m0 from "slugify"`, so Node resolves the package from your `node_modules` like any other ES module.

## Several packages, named exports

```cluub
client Dates
  import dateFns from npm "date-fns"
  import ms from npm "ms"
  extern format(date: text, pattern: text) -> text from dateFns
  extern ms(value: text) -> number
```

`extern format(...) from dateFns` calls the package's `format` export. `extern ms(...)` has the same name as its import, so it calls the package's default export.

## Test it

```cluub
test "a post gets a slug"
  let post = PostService.create("Hello World!")
  expect post.slug is "hello-world"
```

`cluub test` loads the real package, so this checks the actual slug.

## Variations and pitfalls

* **Server only.** npm packages run in the backend. Pages get results through an api.
* **Keep externs small.** Declare only the functions you use, with the narrowest types; an `extern` is the contract the rest of the app relies on.
* **Missing package.** If the package is not installed, the app and the tests don't start: ``The npm package "slugify" is not installed. Run `npm install slugify` in the project.`` `cluub build` warns when it is not in `package.json`.

## See also

* [client reference: npm packages](/reference/client#npm-packages)
* [Calling an external REST API](/cookbook/external-api)
