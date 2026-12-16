import { defineConfig } from "vite";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [
    {
      // The page and the scene refer to images by absolute path (/assets/...), which
      // Vite's bundler does not follow, so copy the whole assets/ dir into the build
      // output verbatim. The sub-pages in public/ use the logo and favicon from it too.
      name: "copy-assets-dir",
      closeBundle() {
        const src = path.resolve(__dirname, "assets");
        const dest = path.resolve(__dirname, "dist/assets");
        if (fs.existsSync(src)) {
          fs.cpSync(src, dest, { recursive: true });
        }
      }
    },
    {
      // Serve public/<name>/index.html for /<name>/ and /<name> in the dev server.
      // In production, Vite copies public/ to dist/ and the host serves it correctly.
      name: "serve-static-subpages",
      configureServer(server) {
        const pages = ["VLEO", "HAPS", "linktree", "privacy", "newsletter", "careers"];
        server.middlewares.use((req, res, next) => {
          // The newsletter page is opened with a query (?confirm=...), which is not part of the path
          const [pathname, query] = req.url.split("?");
          for (const page of pages) {
            // Redirect /<name> → /<name>/ so relative URLs (logo, etc.) resolve correctly
            if (pathname === `/${page}`) {
              res.statusCode = 301;
              res.setHeader("Location", `/${page}/${query ? `?${query}` : ""}`);
              res.end();
              return;
            }
            if (pathname === `/${page}/`) {
              const file = path.resolve(__dirname, `public/${page}/index.html`);
              res.setHeader("Content-Type", "text/html");
              res.end(fs.readFileSync(file));
              return;
            }
          }
          next();
        });
      }
    }
  ],
  server: {
    host: true,
    port: 5173
  }
});
