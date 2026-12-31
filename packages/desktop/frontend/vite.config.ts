import path from 'path';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import svgr from 'vite-plugin-svgr';

import { root as repository, thirdPartyLicenses } from '../../../scripts/third-party/licenses.mjs';

export default defineConfig({
	base:process.env.TORA_UI_BASE||'/',
	plugins: [react(), tailwindcss(), svgr(),{name:'tora-ui-release',transformIndexHtml(){return [{tag:'meta',attrs:{name:'tora-ui-version',content:process.env.TORA_UI_VERSION||'bundled'}},{tag:'meta',attrs:{name:'tora-ui-build',content:process.env.TORA_UI_BUILD||String(Date.now())}}];}},
		// The desktop shell's own runtime packages are listed with the interface that shows them.
		thirdPartyLicenses({ target: 'desktop', manifests: [path.join(repository, 'packages/desktop/package.json')] })],
	server: {
		proxy: {
			'/api': 'http://localhost:3000',
		},
	},
	resolve: {
		alias: {
			'@': path.resolve(__dirname, './src'),
		},
	},
	// The quick ask window (packages/desktop/quick-ask.js) is a page of its own, so it does not load the whole app.
	build: { rollupOptions: { input: { index: path.resolve(__dirname, 'index.html'), 'quick-ask': path.resolve(__dirname, 'quick-ask.html') } } },
	optimizeDeps: {
		include: ['mime-types'],
	},
});
