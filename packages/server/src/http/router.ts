/** A tiny method + path router. Patterns use `:name` for one path segment. */

export type Params = Record<string, string>;

export interface Route<H> {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  pattern: string;
  handler: H;
}

interface Compiled<H> extends Route<H> {
  regex: RegExp;
  names: string[];
}

export type Match<H> =
  | { kind: 'found'; route: Route<H>; params: Params }
  | { kind: 'method_not_allowed'; allow: string[] }
  | { kind: 'not_found' };

export class Router<H> {
  private readonly routes: Compiled<H>[] = [];

  add(method: Route<H>['method'], pattern: string, handler: H): this {
    const names: string[] = [];
    const source = pattern
      .split('/')
      .map((part) => {
        if (part.startsWith(':')) {
          names.push(part.slice(1));
          return '([^/]+)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    this.routes.push({ method, pattern, handler, regex: new RegExp(`^${source}$`), names });
    return this;
  }

  list(): ReadonlyArray<Route<H>> {
    return this.routes;
  }

  match(method: string, pathname: string): Match<H> {
    const allow: string[] = [];
    for (const r of this.routes) {
      const m = r.regex.exec(pathname);
      if (!m) continue;
      if (r.method !== method) {
        allow.push(r.method);
        continue;
      }
      const params: Params = {};
      r.names.forEach((name, i) => {
        let value = m[i + 1] ?? '';
        try {
          value = decodeURIComponent(value);
        } catch {
          /* leave it encoded; the handler's validator refuses it */
        }
        params[name] = value;
      });
      return { kind: 'found', route: r, params };
    }
    return allow.length ? { kind: 'method_not_allowed', allow } : { kind: 'not_found' };
  }
}
