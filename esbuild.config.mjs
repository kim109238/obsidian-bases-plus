import esbuild from 'esbuild';
import process from 'process';
// 노드 내장 목록은 노드가 직접 준다 — 같은 값을 주는 외부 패키지(`builtin-modules`)를 쓰지 않는다.
import { builtinModules } from 'node:module';

const prod = process.argv[2] === 'production';

const context = await esbuild.context({
	// 맨 위 안내 주석(banner)을 달지 않는다 — 릴리스 자산에 주석을 싣지 않는다.
	// 자산 main.js 는 이 설정으로 빌드한 그대로여야 한다 — 커뮤니티 사이트가 공개 리포로 다시 빌드해 바이트 단위로 대조한다.
	entryPoints: ['src/main.ts'],
	bundle: true,
	external: [
		'obsidian',
		'electron',
		'@codemirror/autocomplete',
		'@codemirror/collab',
		'@codemirror/commands',
		'@codemirror/language',
		'@codemirror/lint',
		'@codemirror/search',
		'@codemirror/state',
		'@codemirror/view',
		'@lezer/common',
		'@lezer/highlight',
		'@lezer/lr',
		...builtinModules,
	],
	format: 'cjs',
	target: 'es2018',
	logLevel: 'info',
	sourcemap: prod ? false : 'inline',
	treeShaking: true,
	outfile: 'main.js',
	minify: prod,
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
