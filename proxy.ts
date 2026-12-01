import createMiddleware from "next-intl/middleware";
import { routing } from "./i18n/routing";

export default createMiddleware(routing);

export const config = {
  // Match every route except Next internals, API routes, tracked file links (/f/<code>, no locale) and static files.
  matcher: ["/((?!api|_next|f/|.*\\..*).*)"],
};
