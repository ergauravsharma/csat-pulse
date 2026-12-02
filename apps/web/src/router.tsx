/**
 * A tiny router using the URL's #hash: #/dsats, #/dsats/42, #/reports, #/insights, #/fixes, #/emails, #/admin/categories.
 *
 * Why not a library? We only need a handful of pages, and hash URLs work on any static
 * host with no server setup. The browser's back/forward buttons work because
 * changing the hash adds a history entry, and we listen for "hashchange".
 */
import { useEffect, useState, type ReactNode } from "react";

export type Route =
  | { page: "home" }
  | { page: "queue" }
  | { page: "dsat"; id: number }
  | { page: "reports" }
  | { page: "insights" }
  | { page: "fixes" }
  | { page: "emails" }
  | { page: "categories" }
  | { page: "not-found" };

/** "#/dsats/42" -> { page: "dsat", id: 42 } */
export function parseHash(hash: string): Route {
  const path = hash.replace(/^#/, "") || "/";
  if (path === "/") return { page: "home" };
  if (path === "/dsats") return { page: "queue" };
  if (path === "/reports") return { page: "reports" };
  if (path === "/insights") return { page: "insights" };
  if (path === "/fixes") return { page: "fixes" };
  if (path === "/emails") return { page: "emails" };
  if (path === "/admin/categories") return { page: "categories" };
  const match = /^\/dsats\/(\d+)$/.exec(path);
  if (match) return { page: "dsat", id: Number(match[1]) };
  return { page: "not-found" };
}

/** The current route; re-renders when the hash changes (links, back button) */
export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(window.location.hash));
  useEffect(() => {
    const onChange = () => {
      setRoute(parseHash(window.location.hash));
      window.scrollTo(0, 0); // new page: start at the top
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function navigate(path: string): void {
  window.location.hash = path;
}

/** A link to one of our pages, e.g. <Link to="/dsats/42">open</Link> */
export function Link({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  return (
    <a href={`#${to}`} className={className}>
      {children}
    </a>
  );
}
