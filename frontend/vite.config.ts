import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { cloudflare } from "@cloudflare/vite-plugin";
export default defineConfig({
	envDir: "..",
	plugins: [svelte(), cloudflare({ viteEnvironment: { name: "worker" } })],
	server: { host: "127.0.0.1", port: 5173, strictPort: true },
});
