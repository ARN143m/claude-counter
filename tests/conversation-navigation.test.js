'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function deferred() {
	let resolve;
	let reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

async function flushPromises() {
	await new Promise((resolve) => setImmediate(resolve));
}

function loadMain({ location, metricsForConversation }) {
	const conversationHandlers = new Set();
	const renderedMetrics = [];
	const urlListeners = new Set();
	const anchor = {};

	const ui = {
		initialize() {},
		attachUsageLine() {},
		attachHeader() {},
		setConversationMetrics(metrics) {
			renderedMetrics.push(metrics);
		},
		setPendingCache() {},
		setUsage() {},
		tick() {}
	};

	const CC = {
		DOM: {
			MODEL_SELECTOR_DROPDOWN: 'model-selector',
			CHAT_MENU_TRIGGER: 'chat-menu-trigger'
		},
		ui: {
			CounterUI: class {
				constructor() {
					return ui;
				}
			}
		},
		injectBridgeOnce: () => Promise.resolve(true),
		bridge: {
			on(type, handler) {
				if (type === 'cc:conversation') conversationHandlers.add(handler);
			},
			requestConversation: async () => null,
			requestUsage: async () => null
		},
		tokens: {
			computeConversationMetrics: metricsForConversation
		}
	};

	const window = {
		location,
		addEventListener(type, handler) {
			if (type === 'cc:urlchange') urlListeners.add(handler);
		},
		removeEventListener() {}
	};
	const document = {
		cookie: 'lastActiveOrg=org-1',
		hidden: false,
		body: {},
		querySelector: () => anchor,
		addEventListener() {}
	};
	class MutationObserver {
		observe() {}
		disconnect() {}
	}

	const context = {
		ClaudeCounter: CC,
		window,
		document,
		MutationObserver,
		setInterval() {},
		setTimeout,
		clearTimeout,
		Date,
		Promise
	};
	context.globalThis = context;

	const source = fs.readFileSync(path.join(__dirname, '..', 'src/content/main.js'), 'utf8');
	vm.runInNewContext(source, context, { filename: 'src/content/main.js' });

	return {
		emitConversation(payload) {
			for (const handler of conversationHandlers) handler(payload);
		},
		async navigate(pathname) {
			location.pathname = pathname;
			for (const listener of urlListeners) listener();
			await flushPromises();
		},
		renderedMetrics
	};
}

test('an older conversation cannot overwrite metrics after navigating to another chat', async () => {
	const olderMetrics = deferred();
	const harness = loadMain({
		location: { pathname: '/chat/older-chat' },
		metricsForConversation(conversation) {
			if (conversation.id === 'older-chat') return olderMetrics.promise;
			return Promise.resolve({ totalTokens: 20, cachedUntil: null });
		}
	});
	await flushPromises();

	harness.emitConversation({
		orgId: 'org-1',
		conversationId: 'older-chat',
		data: { id: 'older-chat' }
	});
	await harness.navigate('/chat/current-chat');

	harness.emitConversation({
		orgId: 'org-1',
		conversationId: 'current-chat',
		data: { id: 'current-chat' }
	});
	await flushPromises();
	assert.equal(harness.renderedMetrics.at(-1).totalTokens, 20);

	olderMetrics.resolve({ totalTokens: 10, cachedUntil: null });
	await flushPromises();

	assert.equal(
		harness.renderedMetrics.at(-1).totalTokens,
		20,
		'late metrics from the previous chat must not replace the current chat metrics'
	);
});
