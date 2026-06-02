// Example apps shown in the editor's "Example" dropdown. Every source here was
// test-built against the live sandbox (POST /api/build returns ok) before shipping, so
// each one compiles and instantiates. They use only the public Flare API and
// include the two pinned sandbox lines so the displayed code is complete.
import { STARTER } from "./starter";

export interface RequestPreset {
  label: string;
  method: string;
  path: string;
  /** Header lines in "Key: Value" form, one per line. */
  headers?: string;
  body?: string;
}

export interface Example {
  id: string;
  label: string;
  description: string;
  source: string;
  requests: RequestPreset[];
}

const params = `import { FlareHost, FlareResponse } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

const host = new FlareHost(cf);

// Path params are written :name and read from ctx.req.rawRouteParams.
host.http.get("/greet/:name", (ctx) =>
  new FlareResponse(200, { hello: ctx.req.rawRouteParams.name }));

// Try /greet/ada in the request panel →
host.http.get("/", () => new FlareResponse(200, { try: "/greet/ada" }));

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const echo = `import { FlareHost, FlareResponse } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

const host = new FlareHost(cf);

// ctx.req.text() reads the raw body; ctx.req.method is the verb. To parse and
// validate a typed body instead, use a contract (see the "Validated input" example).
host.http.post("/echo", async (ctx) =>
  new FlareResponse(200, { method: ctx.req.method, body: await ctx.req.text() }));

// Pick POST, path /echo, and add a JSON body in the request panel →
host.http.get("/", () => new FlareResponse(200, { hint: "POST /echo with a JSON body" }));

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const queryHeaders = `import { FlareHost, FlareResponse } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

const host = new FlareHost(cf);

// Read query params from ctx.req.rawQueryParams; set response headers via the
// third FlareResponse argument.
host.http.get("/search", (ctx) => {
  const q = ctx.req.rawQueryParams.get("q") ?? "";
  return new FlareResponse(200, { query: q, length: q.length }, {
    headers: { "x-powered-by": "flare" },
  });
});

// Try path /search?q=flare in the request panel →
host.http.get("/", () => new FlareResponse(200, { try: "/search?q=flare" }));

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const authMiddleware = `import { FlareHost, FlareResponse } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

const host = new FlareHost(cf);

// An inline "before" middleware runs ahead of every route. Returning a response
// from it short-circuits the request. Here, a simple auth gate.
host.http.before((ctx) => {
  if (!ctx.req.headers.get("authorization")) {
    return new FlareResponse(401, { error: "missing Authorization header" });
  }
});

host.http.get("/secret", () => new FlareResponse(200, { secret: 42 }));

// Add a header "authorization: Bearer demo" in the request panel to get through →
__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const contracts = `import { FlareHost, FlareResponse, flareContract, model, str, int } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

// A contract validates + types inputs before your handler runs. Invalid input
// never reaches the handler; it's rejected automatically.
class CreateUser extends model({ name: str.min(1), email: str }) {}

const Users = flareContract({
  getUser: { route: { id: int } },      // /users/:id  →  id is a number
  createUser: { body: CreateUser },      // POST body is validated
});

const host = new FlareHost(cf);

host.http.get("/users/:id", { contract: Users.getUser }, (ctx) => {
  const { route } = ctx.extract(Users.getUser);
  return new FlareResponse(200, { id: route.id });
});

host.http.post("/users", { contract: Users.createUser }, (ctx) => {
  const { body } = ctx.extract(Users.createUser);
  return new FlareResponse(201, { created: body.name, email: body.email });
});

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const errors = `import { FlareHost, FlareResponse } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

const host = new FlareHost(cf);

// A central error handler maps thrown errors to responses.
host.http.error((err) => new FlareResponse(500, { caught: err.message }));

host.http.get("/boom", () => {
  throw new Error("something went wrong");
});

// Try path /boom in the request panel →
host.http.get("/", () => new FlareResponse(200, { try: "/boom" }));

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const services = `import { FlareHost, FlareResponse, FlareService } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

// Two scoped services with a dependency. The compiled DI graph (Greeter → Clock)
// shows up live in the Graph tab → open it after this builds.
class Clock extends FlareService {
  static deps = [];
  now() { return new Date().toISOString(); }
}

class Greeter extends FlareService {
  static deps = [Clock];
  private readonly clock = this.inject(Clock);
  greet(name: string) { return { hello: name, at: this.clock.now() }; }
}

const host = new FlareHost(cf);
host.scoped(Clock);
host.scoped(Greeter);

host.http.get("/greet/:name", { inject: [Greeter] }, (ctx, scope) =>
  new FlareResponse(200, scope.inject(Greeter).greet(ctx.req.rawRouteParams.name)));

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)
const app = host.build();
export default app.export();
`;

const controller = `import { ControllerBase, FlareHost } from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { Get, Post } from "@flare-ts/core/decorators";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

// Class-based routing with decorators. The controller is mounted at a prefix;
// each method's @Get/@Post path is relative to it.
class TodosController extends ControllerBase {
  static override deps = [];
  static override state = [];

  @Get("")
  list() {
    return this.ok({ todos: ["learn flare", "ship it"] });
  }

  @Post("")
  add() {
    return this.ok({ added: true });
  }
}

const host = new FlareHost(cf);
host.http.controller("/todos", TodosController);

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const restApi = `import {
  FlareHost, FlareResponse, FlareService,
  flareConfig, flareContract, model, str, int, defaultTo,
} from "@flare-ts/core";
import { cf } from "@flare-ts/core/cloudflare";
import { __sandboxSetup } from "./sandbox-sink"; // sandbox: log transport + compiled-graph (leave this in)

// A small REST API that shows off the compiled graph: typed config, a multi-level
// DI chain, CORS, request-logging middleware, contract-validated inputs, and
// several routes. Open the Graph tab to see the layered service dependencies →

// Typed config section. With the cf adapter and no flare.json, defaultTo supplies
// the value; in production override it with FLARE__db__url or a bundled flare.json.
const DbConfig = flareConfig("db", {
  url: defaultTo("postgres://demo/app", str),
});

class Clock extends FlareService {
  static deps = [];
  now() { return new Date().toISOString(); }
}

class Database extends FlareService {
  static deps = [];
  static config = [DbConfig];
  url() { return this.config(DbConfig).url; }
}

class UserRepo extends FlareService {
  static deps = [Database];
  private readonly db = this.inject(Database);
  all() { return [{ id: 1, name: "Ada", db: this.db.url() }, { id: 2, name: "Lin", db: this.db.url() }]; }
  find(id: number) { return this.all().find((u) => u.id === id) ?? null; }
}

class UserService extends FlareService {
  static deps = [UserRepo, Clock];
  private readonly repo = this.inject(UserRepo);
  private readonly clock = this.inject(Clock);
  list() { return { users: this.repo.all(), at: this.clock.now() }; }
  get(id: number) { return this.repo.find(id); }
}

class NewUser extends model({ name: str.min(1) }) {}
const Api = flareContract({
  getUser: { route: { id: int } },
  createUser: { body: NewUser },
});

const host = new FlareHost(cf);

host.cfg(DbConfig);

host.scoped(Clock);
host.scoped(Database);
host.scoped(UserRepo);
host.scoped(UserService);

host.http.cors({ origins: "*" });

// Request-logging middleware (doesn't short-circuit). It adds a pipeline step.
host.http.before((ctx) => { host.logger.info("request", { path: ctx.req.path }); });

host.http.get("/health", () => new FlareResponse(200, { ok: true }));

host.http.get("/users", { inject: [UserService] }, (_ctx, scope) =>
  new FlareResponse(200, scope.inject(UserService).list()));

host.http.get("/users/:id", { inject: [UserService], contract: Api.getUser }, (ctx, scope) => {
  const { route } = ctx.extract(Api.getUser);
  const user = scope.inject(UserService).get(route.id);
  return user ? new FlareResponse(200, user) : new FlareResponse(404, { error: "not found" });
});

host.http.post("/users", { contract: Api.createUser }, (ctx) => {
  const { body } = ctx.extract(Api.createUser);
  return new FlareResponse(201, { created: body.name });
});

__sandboxSetup(host); // sandbox: registers the log transport + graph route (leave this in)

const app = host.build();
export default app.export();
`;

const JSON_CT = "content-type: application/json";

export const EXAMPLES: Example[] = [
  {
    id: "hello",
    label: "Hello Flare",
    description: "A minimal Flare app: one JSON route, plus a route that emits logs.",
    source: STARTER,
    requests: [
      { label: "GET /", method: "GET", path: "/" },
      { label: "GET /logs", method: "GET", path: "/logs" },
    ],
  },
  {
    id: "params",
    label: "Routing & params",
    description: "Path parameters with :name, read from ctx.req.rawRouteParams.",
    source: params,
    requests: [
      { label: "GET /greet/ada", method: "GET", path: "/greet/ada" },
      { label: "GET /", method: "GET", path: "/" },
    ],
  },
  {
    id: "echo",
    label: "Echo (request body)",
    description: "Read the request body with ctx.req.json() and echo it back.",
    source: echo,
    requests: [
      { label: "POST /echo", method: "POST", path: "/echo", headers: JSON_CT, body: '{ "hello": "world" }' },
      { label: "GET /", method: "GET", path: "/" },
    ],
  },
  {
    id: "query",
    label: "Query & headers",
    description: "Read query-string params and set response headers.",
    source: queryHeaders,
    requests: [
      { label: "GET /search?q=flare", method: "GET", path: "/search?q=flare" },
      { label: "GET /", method: "GET", path: "/" },
    ],
  },
  {
    id: "auth",
    label: "Auth middleware",
    description: "An inline before() hook that gates requests on an Authorization header.",
    source: authMiddleware,
    requests: [
      { label: "GET /secret, no token (401)", method: "GET", path: "/secret" },
      { label: "GET /secret, with token", method: "GET", path: "/secret", headers: "authorization: Bearer demo" },
    ],
  },
  {
    id: "contracts",
    label: "Validated input",
    description: "Contracts validate and type inputs before the handler runs.",
    source: contracts,
    requests: [
      { label: "GET /users/42", method: "GET", path: "/users/42" },
      { label: "POST /users", method: "POST", path: "/users", headers: JSON_CT, body: '{ "name": "Ada", "email": "ada@example.com" }' },
      { label: "POST /users, invalid", method: "POST", path: "/users", headers: JSON_CT, body: '{ "name": "" }' },
    ],
  },
  {
    id: "services",
    label: "Services & DI",
    description: "Scoped services with a dependency. See the live DI edge in the Graph tab.",
    source: services,
    requests: [{ label: "GET /greet/ada", method: "GET", path: "/greet/ada" }],
  },
  {
    id: "rest-api",
    label: "REST API (full graph)",
    description: "A multi-level DI chain, middleware, contracts, and several routes: the richest Graph tab.",
    source: restApi,
    requests: [
      { label: "GET /health", method: "GET", path: "/health" },
      { label: "GET /users", method: "GET", path: "/users" },
      { label: "GET /users/1", method: "GET", path: "/users/1" },
      { label: "POST /users", method: "POST", path: "/users", headers: JSON_CT, body: '{ "name": "Grace" }' },
    ],
  },
  {
    id: "errors",
    label: "Error handling",
    description: "A central error handler maps thrown errors to responses.",
    source: errors,
    requests: [
      { label: "GET /boom", method: "GET", path: "/boom" },
      { label: "GET /", method: "GET", path: "/" },
    ],
  },
  {
    id: "controller",
    label: "Controller (decorators)",
    description: "Class-based routing with @Get / @Post decorators.",
    source: controller,
    requests: [
      { label: "GET /todos", method: "GET", path: "/todos" },
      { label: "POST /todos", method: "POST", path: "/todos" },
    ],
  },
];
