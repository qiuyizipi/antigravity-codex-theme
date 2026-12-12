import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const telemetry = require('../codex_telemetry_rail.js');

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const LIVE_ASAR = 'C:\\Users\\刘辉\\AppData\\Local\\Programs\\Antigravity\\resources\\app.asar';

test('formatCompactNum formats large and small token counts cleanly', () => {
    assert.equal(telemetry.formatCompactNum(null), '—');
    assert.equal(telemetry.formatCompactNum(950), '950');
    assert.equal(telemetry.formatCompactNum(84230), '84.2k');
    assert.equal(telemetry.formatCompactNum(1_250_000), '1.25M');
});

test('formatResetCountdown supports ISO timestamps and protobuf Duration objects', () => {
    const now = Date.parse('2026-11-25T08:00:00Z');
    assert.equal(telemetry.formatResetCountdown(null, now), '—');
    assert.equal(telemetry.formatResetCountdown('2026-11-25T08:00:30Z', now), '即将刷新');
    assert.equal(telemetry.formatResetCountdown('2026-11-25T08:45:00Z', now), '45分钟后');
    assert.equal(telemetry.formatResetCountdown('2026-11-25T11:20:00Z', now), '3小时20分后');
    const twoDaysSec = Math.floor(Date.parse('2026-11-27T12:00:00Z') / 1000);
    assert.equal(telemetry.formatResetCountdown({ seconds: twoDaysSec, nanos: 0 }, now), '2天4小时后');
});

test('normalizeQuotaSnapshot deduplicates model variants, matches active model, and parses credits', () => {
    const userStatusRes = {
        userStatus: {
            planStatus: {
                planInfo: { planName: 'Google AI Pro' },
                usedPromptCredits: 120,
                availablePromptCredits: 880,
                usedFlexCredits: 50,
                availableFlexCredits: 450,
            },
            cascadeModelConfigData: {
                clientModelConfigs: [
                    {
                        label: 'Gemini 4 Neon (High)',
                        modelId: 'MODEL_GEMINI_4_NEON_HIGH',
                        quotaInfo: { remainingFraction: 0.78, resetTime: '2026-11-25T12:00:00Z' },
                    },
                    {
                        label: 'Gemini 4 Neon (XHigh)',
                        modelId: 'MODEL_GEMINI_4_NEON_XHIGH',
                        quotaInfo: { remainingFraction: 0.78, resetTime: '2026-11-25T12:00:00Z' },
                    },
                    {
                        label: 'Gemini 4 Hydrogen',
                        modelId: 'MODEL_GEMINI_4_HYDROGEN',
                        quotaInfo: { remainingFraction: 0.94, resetTime: '2026-11-25T10:00:00Z' },
                    },
                ],
            },
        },
    };
    const quotaSummaryRes = {
        summary: {
            groups: [
                {
                    displayName: 'Gemini 4',
                    buckets: [
                        {
                            description: 'Gemini 4 Neon',
                            refreshWindowLabel: '5小时窗',
                            remainingFraction: 0.78,
                            resetTime: '2026-11-25T12:00:00Z',
                        },
                        {
                            description: 'Claude / 第三方池',
                            refreshWindowLabel: '每周限额',
                            remainingFraction: 0.4,
                            resetTime: '2026-11-28T00:00:00Z',
                        },
                    ],
                },
            ],
        },
    };

    const snap = telemetry.normalizeQuotaSnapshot(userStatusRes, quotaSummaryRes, 'Gemini 4 Neon (High)');
    assert.equal(snap.ok, true);
    assert.equal(snap.planName, 'Google AI Pro');
    assert.equal(snap.activeQuota.label, 'Gemini 4 Neon');
    assert.equal(snap.activeQuota.remainingPct, 78);
    assert.equal(snap.activeQuota.usedPct, 22);
    // Legacy Windsurf Prompt/Flow fields are ignored; only positive AI Flex credits remain
    assert.equal(snap.credits.length, 1);
    assert.equal(snap.credits[0].available, 450);
    // Official summary buckets take strict priority: should NOT append Gemini 4 Hydrogen as extra model bucket
    assert.equal(snap.buckets.length, 2);
    assert.ok(snap.buckets.some((b) => b.label === 'Claude / 第三方池' && b.usedPct === 60));
});

test('normalizeQuotaSnapshot merges shared model pools and drops 0/0 legacy credits when summary is empty', () => {
    const userStatusRes = {
        userStatus: {
            planStatus: {
                planInfo: { planName: 'Google AI Pro' },
                usedPromptCredits: 0,
                availablePromptCredits: 0,
                usedFlexCredits: 20,
                availableFlexCredits: 480,
            },
            cascadeModelConfigData: {
                clientModelConfigs: [
                    { label: 'Gemini 4 Neon (High)', quotaInfo: { remainingFraction: 0.8, resetTime: '2026-11-25T15:00:00Z' } },
                    { label: 'Gemini 4 Neon (XHigh)', quotaInfo: { remainingFraction: 0.8, resetTime: '2026-11-25T15:00:00Z' } },
                    { label: 'Gemini 4 Carbon (High)', quotaInfo: { remainingFraction: 0.8, resetTime: '2026-11-25T15:00:12Z' } },
                    { label: 'Gemini 4 Hydrogen (High)', quotaInfo: { remainingFraction: 0.8, resetTime: '2026-11-25T15:00:05Z' } },
                    { label: 'Gemini 4 Argon', quotaInfo: { remainingFraction: 1, resetTime: '2026-11-25T18:00:00Z' } },
                    { label: 'Claude Sonnet 4.6', quotaInfo: { remainingFraction: 0.65, resetTime: '2026-11-27T00:00:00Z' } },
                    { label: 'Claude Opus 4.6', quotaInfo: { remainingFraction: 0.65, resetTime: '2026-11-27T00:00:10Z' } },
                ],
            },
        },
    };

    const snap = telemetry.normalizeQuotaSnapshot(userStatusRes, {}, 'Gemini 4 Hydrogen (High)');
    assert.equal(snap.ok, true);
    assert.equal(snap.buckets.length, 3);
    assert.deepEqual(snap.buckets.map((b) => b.label), ['Gemini 4 共享池', 'Gemini 4 Argon', 'Claude 共享池']);
    assert.equal(snap.activeQuota.label, 'Gemini 4 共享池');
    assert.equal(snap.activeQuota.remainingPct, 80);
    assert.deepEqual(snap.activeQuota.members, ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen']);
    // 0/0 Prompt credits filtered out, only non-zero Flex credits retained
    assert.equal(snap.credits.length, 1);
    assert.equal(snap.credits[0].available, 480);
});

test('normalizeQuotaSnapshot handles proto3 omitted 0%, distinct sub-pools, and 2s reset jitter', () => {
    // 1) Proto3 omitted remainingFraction=0 when resetTime exists -> exhausted (0% remaining / 100% used)
    const exhaustedSnap = telemetry.normalizeQuotaSnapshot({
        userStatus: {
            cascadeModelConfigData: {
                clientModelConfigs: [
                    { label: 'Gemini 4 Neon', quotaInfo: { resetTime: '2026-11-25T12:00:00Z' } },
                ],
            },
        },
    }, {}, 'Gemini 4 Neon');
    assert.equal(exhaustedSnap.activeQuota.remainingPct, 0);
    assert.equal(exhaustedSnap.activeQuota.usedPct, 100);

    const exhaustedSummary = telemetry.normalizeQuotaSnapshot({}, {
        summary: {
            groups: [
                {
                    displayName: 'Gemini 4',
                    buckets: [{ displayName: 'Gemini 4', resetTime: '2026-11-25T12:00:00Z' }],
                },
            ],
        },
    }, 'Gemini 4 Neon');
    assert.equal(exhaustedSummary.activeQuota.remainingPct, 0);
    assert.equal(exhaustedSummary.activeQuota.usedPct, 100);

    // 2) Two distinct Gemini sub-pools (Gemini 4 vs Gemini 3) must both be kept
    const multiPoolSnap = telemetry.normalizeQuotaSnapshot({
        userStatus: {
            cascadeModelConfigData: {
                clientModelConfigs: [
                    { label: 'Gemini 4 Neon', quotaInfo: { remainingFraction: 0.7, resetTime: '2026-11-25T12:00:00Z' } },
                    { label: 'Gemini 4 Carbon', quotaInfo: { remainingFraction: 0.7, resetTime: '2026-11-25T12:00:00Z' } },
                    { label: 'Gemini 3 Pro', quotaInfo: { remainingFraction: 1, resetTime: '2026-11-25T15:00:00Z' } },
                    { label: 'Gemini 3 Flash', quotaInfo: { remainingFraction: 1, resetTime: '2026-11-25T15:00:00Z' } },
                ],
            },
        },
    }, {}, 'Gemini 4 Neon');
    assert.equal(multiPoolSnap.buckets.length, 2);
    assert.deepEqual(multiPoolSnap.buckets.map((b) => b.label), ['Gemini 4 共享池', 'Gemini 3 共享池']);

    // 3) 2-second jitter across :30 boundary still merges into one pool
    const jitterSnap = telemetry.normalizeQuotaSnapshot({
        userStatus: {
            cascadeModelConfigData: {
                clientModelConfigs: [
                    { label: 'Gemini 4 Neon', quotaInfo: { remainingFraction: 0.8, resetTime: '2026-11-25T12:00:29Z' } },
                    { label: 'Gemini 4 Hydrogen', quotaInfo: { remainingFraction: 0.8, resetTime: '2026-11-25T12:00:31Z' } },
                ],
            },
        },
    }, {}, 'Gemini 4 Neon');
    assert.equal(jitterSnap.buckets.length, 1);
    assert.equal(jitterSnap.buckets[0].label, 'Gemini 4 共享池');
});

test('normalizeQuotaSnapshot handles empty or disabled payloads gracefully', () => {
    const snap = telemetry.normalizeQuotaSnapshot({}, {}, '');
    assert.equal(snap.ok, true);
    assert.equal(snap.activeQuota, null);
    assert.deepEqual(snap.buckets, []);
    assert.deepEqual(snap.credits, []);
});

test('generated main & preload telemetry scripts pass vm.Script syntax validation', () => {
    const mainNoWatch = telemetry.buildMainTelemetryInjection(null);
    const mainWatch = telemetry.buildMainTelemetryInjection('D:\\APP\\test\\codex_theme.css');
    const preloadScript = telemetry.buildPreloadTelemetryInjection();

    assert.doesNotThrow(() => new vm.Script(mainNoWatch));
    assert.doesNotThrow(() => new vm.Script(mainWatch));
    assert.doesNotThrow(() => new vm.Script(preloadScript));
    assert.ok(!mainNoWatch.includes('codex:read-hot-css'));
    assert.ok(mainWatch.includes('codex:read-hot-css'));
    assert.ok(mainNoWatch.includes('codex:quota-snapshot'));
    assert.ok(mainNoWatch.includes('codex:metrics-fallback'));
    assert.ok(preloadScript.includes('codex-telemetry-rail-host'));
    assert.ok(preloadScript.includes('codex.telemetryRail.pos'));
    assert.ok(preloadScript.includes('setPointerCapture'));
    assert.ok(preloadScript.includes('btn-reset-pos'));
    assert.ok(preloadScript.includes('ctx-ring-arc'));
    assert.ok(preloadScript.includes('docListenersBound'));
    assert.ok(preloadScript.includes('quota-active-windows'));
    assert.ok(preloadScript.includes('查看其他配额'));
    assert.ok(preloadScript.includes('visibilitychange'));
    assert.ok(preloadScript.includes('lastRequestCount'));
    assert.ok(preloadScript.includes('刚刚更新'));
    assert.ok(mainNoWatch.includes('forceRefresh: true'));
    assert.ok(mainNoWatch.includes('forceRefresh: false'));
    assert.ok(mainNoWatch.includes('hasOfficialSummaryBuckets'));
    assert.ok(mainNoWatch.includes('summaryFetchedAt'));
    assert.ok(preloadScript.includes('60000'));
    assert.ok(preloadScript.includes('45000'));
    assert.ok(preloadScript.includes('15000'));
    assert.ok(mainNoWatch.includes('10000'));
    assert.ok(mainNoWatch.includes('generatorMetadataOffset'));
    assert.ok(mainNoWatch.includes('includeMessages: false'));
    assert.ok(mainNoWatch.includes('32 * 1024 * 1024'));
    assert.equal(mainNoWatch.includes('startIndex: 0'), false);
});

test('extractGeneratorSlot & summarizeMetricSlots handle trailing empty steps, usage context fallback, TTFT spikes, and durations', () => {
    const slots = [
        // 1) Step 1: normal response with string duration, thinking subtract, and usage fallback (no estimatedTokensUsed)
        telemetry.extractGeneratorSlot({
            chatModel: {
                model: 'MODEL_GEMINI_4_NEON_XHIGH',
                timeToFirstToken: { seconds: 1, nanos: 200_000_000 },
                streamingDuration: '2.5s',
                usage: {
                    inputTokens: '1000',
                    cacheReadTokens: '4000',
                    cacheWriteTokens: '500',
                    outputTokens: '500',
                    thinkingOutputTokens: '200',
                },
                chatStartMetadata: {
                    contextWindowMetadata: {
                        maxContextTokens: '1000000',
                    },
                },
            },
        }),
        // 2) Step 2: TTFT spike glitch (ttft >= 2 && dur < 1 && ttft/dur >= 20) -> speed filtered, valid estimatedTokensUsed retained
        telemetry.extractGeneratorSlot({
            chatModel: {
                model: 'MODEL_GEMINI_4_NEON_XHIGH',
                timeToFirstToken: '10s',
                streamingDuration: '0.4s',
                usage: {
                    responseOutputTokens: 100,
                },
                chatStartMetadata: {
                    contextWindowMetadata: {
                        estimatedTokensUsed: 12000,
                        maxContextTokens: 1000000,
                    },
                },
            },
        }),
        // 3) Step 3: trailing non-chat / empty step must NOT wipe previous context/speed
        telemetry.extractGeneratorSlot({ toolCallOnly: true }),
        telemetry.extractGeneratorSlot({ chatModel: {} }),
    ];

    assert.equal(slots[0].speed.tps, 120); // (500 - 200) / 2.5
    assert.equal(slots[0].context.usedTokens, 5800); // 1000 + 4000 + 500 + (500 - 200)
    assert.equal(slots[1].speed.tps, null); // spike filtered
    assert.equal(slots[1].speed.ttft, 10);
    assert.equal(slots[2], null);
    assert.equal(slots[3], null);

    const modelMap = new Map([['model_gemini_4_neon_xhigh', 'Gemini 4 Neon (XHigh)']]);
    const summary = telemetry.summarizeMetricSlots(slots, modelMap);
    assert.equal(summary.context.usedTokens, 12000);
    assert.equal(summary.context.maxTokens, 1000000);
    assert.ok(Math.abs(summary.context.usedFraction - 0.012) < 1e-9);
    assert.equal(summary.context.model, 'Gemini 4 Neon (XHigh)');
    assert.equal(summary.speed.latestTps, 120);
    assert.equal(summary.speed.sessionTps, 120);
    assert.equal(summary.speed.ttftSeconds, 10);
    assert.equal(summary.cache.session.requests, 1);
    assert.equal(summary.cache.session.readTokens, 4000);

    // 4) Switching model without usedTokens must NOT mix Model B's maxContextTokens into Model A's usedTokens
    const switchSlots = [
        telemetry.extractGeneratorSlot({
            chatModel: {
                model: 'MODEL_A',
                chatStartMetadata: {
                    contextWindowMetadata: {
                        estimatedTokensUsed: 140000,
                        maxContextTokens: 200000,
                    },
                },
            },
        }),
        telemetry.extractGeneratorSlot({
            chatModel: {
                model: 'MODEL_B',
                chatStartMetadata: {
                    contextWindowMetadata: {
                        maxContextTokens: 400000,
                    },
                },
            },
        }),
    ];
    const switchSummary = telemetry.summarizeMetricSlots(switchSlots, { model_a: 'Model A', model_b: 'Model B' });
    assert.equal(switchSummary.context.model, 'Model A');
    assert.equal(switchSummary.context.maxTokens, 200000);
    assert.ok(Math.abs(switchSummary.context.usedFraction - 0.7) < 1e-9);
});

test('normalizeQuotaSnapshot unwraps RetrieveUserQuotaSummary.response with both 5h and weekly windows', () => {
    const rpcWrapped = {
        response: {
            groups: [
                {
                    displayName: 'Gemini 4',
                    buckets: [
                        {
                            bucketId: 'g4_weekly',
                            displayName: 'Weekly limit',
                            refreshWindowLabel: 'Weekly',
                            remainingFraction: 0.62,
                            resetTime: '2026-11-30T00:00:00Z',
                        },
                        {
                            bucketId: 'g4_5h',
                            displayName: '5-hour limit',
                            refreshWindowLabel: '5 hours',
                            remainingFraction: 0.9,
                            resetTime: '2026-11-25T16:00:00Z',
                        },
                    ],
                },
                {
                    displayName: 'Claude',
                    buckets: [
                        {
                            bucketId: 'claude_5h',
                            refreshWindowLabel: '5-hour',
                            remainingFraction: 1,
                            resetTime: '2026-11-25T16:00:00Z',
                        },
                        {
                            bucketId: 'claude_weekly',
                            refreshWindowLabel: '7d',
                            remainingFraction: 0.85,
                            resetTime: '2026-11-30T00:00:00Z',
                        },
                    ],
                },
            ],
        },
    };
    const snap = telemetry.normalizeQuotaSnapshot({}, rpcWrapped, 'Gemini 4 Neon');
    assert.equal(snap.ok, true);
    assert.equal(snap.activeQuota.label, 'Gemini 4');
    assert.equal(snap.activeWindows.length, 2);
    assert.deepEqual(snap.activeWindows.map((w) => w.windowLabel), ['5小时', '周额度']);
    assert.equal(snap.activeWindows[0].remainingPct, 90);
    assert.equal(snap.activeWindows[1].remainingPct, 62);
    assert.equal(snap.buckets.length, 4);

    // Flat response.buckets[] with window suffixes in displayName
    const flatResp = {
        response: {
            buckets: [
                { displayName: 'Gemini Weekly limit', remainingFraction: 0.55, resetTime: '2026-11-30T00:00:00Z' },
                { displayName: 'Gemini 5-hour limit', remainingFraction: 0.95, resetTime: '2026-11-25T16:00:00Z' },
            ],
        },
    };
    const flatSnap = telemetry.normalizeQuotaSnapshot({}, flatResp, 'Gemini 4 Neon');
    assert.equal(flatSnap.activeQuota.label, 'Gemini');
    assert.deepEqual(flatSnap.activeWindows.map((w) => w.windowLabel), ['5小时', '周额度']);
});

test('normalizeQuotaSnapshot normalizes "Five Hour/Weekly Limit Remaining" buckets, drops legacy Prompt/Flow credits, and orders 5h before weekly', () => {
    const userStatusRes = {
        userStatus: {
            planStatus: {
                planInfo: { planName: 'Google AI Ultra' },
                usedPromptCredits: 10,
                availablePromptCredits: 990,
                usedFlowCredits: 0,
                availableFlowCredits: 100,
                usedFlexCredits: 0,
                availableFlexCredits: 0,
            },
        },
    };
    const quotaSummaryRes = {
        response: {
            groups: [
                {
                    displayName: 'Gemini',
                    buckets: [
                        {
                            bucketId: 'gemini_weekly',
                            displayName: 'Weekly Limit Remaining',
                            remainingFraction: 0.92,
                            resetTime: '2026-11-30T00:00:00Z',
                        },
                        {
                            bucketId: 'gemini_5h',
                            displayName: 'Five Hour Limit Remaining',
                            remainingFraction: 1,
                            resetTime: '2026-11-26T20:00:00Z',
                        },
                    ],
                },
                {
                    displayName: 'Claude',
                    buckets: [
                        {
                            bucketId: 'claude_weekly',
                            displayName: 'Weekly Limit Remaining',
                            remainingFraction: 1,
                            resetTime: '2026-11-30T00:00:00Z',
                        },
                        {
                            bucketId: 'claude_5h',
                            displayName: 'Five Hour Limit Remaining',
                            remainingFraction: 1,
                            resetTime: '2026-11-26T20:00:00Z',
                        },
                    ],
                },
            ],
        },
    };

    const snap = telemetry.normalizeQuotaSnapshot(userStatusRes, quotaSummaryRes, 'Gemini 3.1 Pro');
    assert.equal(snap.ok, true);
    assert.deepEqual(snap.credits, []);
    assert.equal(snap.activeQuota.label, 'Gemini');
    assert.deepEqual(snap.activeWindows.map((w) => [w.label, w.windowLabel]), [
        ['Gemini', '5小时'],
        ['Gemini', '周额度'],
    ]);
    assert.deepEqual(snap.buckets.map((b) => [b.label, b.windowLabel]), [
        ['Gemini', '5小时'],
        ['Gemini', '周额度'],
        ['Claude', '5小时'],
        ['Claude', '周额度'],
    ]);
});

test('normalizeQuotaSnapshot prevents weekly window from being misclassified as 5h across cross-mentions, underscores, short reset, and duplicate top buckets', () => {
    // 1) Cross-mention descriptions (with displayName and description-only)
    const crossMentionDescOnly = telemetry.normalizeQuotaSnapshot({}, {
        response: {
            groups: [
                {
                    displayName: 'Gemini Models',
                    buckets: [
                        {
                            bucketId: 'b_w',
                            description: 'You have hit your weekly limit, the 5-hour limit does not currently apply. Resets later.',
                            remainingFraction: 0.73,
                            resetTime: Date.now() + 4 * 24 * 3600 * 1000,
                        },
                        {
                            bucketId: 'b_5h',
                            description: 'You have hit your 5-hour limit, so the weekly limit does not currently apply.',
                            remainingFraction: 0.92,
                            resetTime: Date.now() + 3 * 3600 * 1000,
                        },
                    ],
                },
            ],
        },
    }, 'Gemini 4 Neon');
    assert.deepEqual(crossMentionDescOnly.activeWindows.map((w) => [w.windowLabel, w.remainingPct]), [
        ['5小时', 92],
        ['周额度', 73],
    ]);

    const crossMentionNamed = telemetry.normalizeQuotaSnapshot({}, {
        response: {
            groups: [
                {
                    displayName: 'Gemini Models',
                    buckets: [
                        {
                            bucketId: 'pool_a',
                            displayName: 'Weekly Limit Remaining',
                            description: 'You have hit your weekly limit, the 5-hour limit does not currently apply.',
                            remainingFraction: 0.73,
                            resetTime: Date.now() + 3 * 3600 * 1000,
                        },
                        {
                            bucketId: 'pool_b',
                            displayName: 'Five Hour Limit Remaining',
                            description: 'You have hit your 5-hour limit, so the weekly limit does not currently apply.',
                            remainingFraction: 0.92,
                            resetTime: Date.now() + 2 * 3600 * 1000,
                        },
                    ],
                },
            ],
        },
    }, 'Gemini 4 Neon');
    assert.deepEqual(crossMentionNamed.activeWindows.map((w) => [w.windowLabel, w.remainingPct]), [
        ['5小时', 92],
        ['周额度', 73],
    ]);

    // 2) Underscore-delimited bucketId / window when weekly reset is < 18h away (e.g. 10h)
    const underscoreSnap = telemetry.normalizeQuotaSnapshot({}, {
        response: {
            groups: [
                {
                    displayName: 'Gemini Models',
                    buckets: [
                        {
                            bucketId: 'gemini_weekly',
                            window: 'QUOTA_WINDOW_WEEKLY',
                            remainingFraction: 0.73,
                            resetTime: Date.now() + 10 * 3600 * 1000,
                        },
                        {
                            bucketId: 'gemini_5h',
                            window: 'QUOTA_WINDOW_5H',
                            remainingFraction: 0.92,
                            resetTime: Date.now() + 3 * 3600 * 1000,
                        },
                    ],
                },
            ],
        },
    }, 'Gemini 4 Neon');
    assert.deepEqual(underscoreSnap.activeWindows.map((w) => [w.windowLabel, w.remainingPct]), [
        ['5小时', 92],
        ['周额度', 73],
    ]);

    // 3) Unlabeled pair: 10h (>6h threshold) and both <6h (2h vs 4h) never produce two '5小时'
    const fallback10hSnap = telemetry.normalizeQuotaSnapshot({}, {
        response: {
            groups: [
                {
                    displayName: 'Gemini Models',
                    buckets: [
                        { bucketId: 'u1', remainingFraction: 0.73, resetTime: Date.now() + 10 * 3600 * 1000 },
                        { bucketId: 'u2', remainingFraction: 0.92, resetTime: Date.now() + 3 * 3600 * 1000 },
                    ],
                },
            ],
        },
    }, 'Gemini 4 Neon');
    assert.deepEqual(fallback10hSnap.activeWindows.map((w) => [w.windowLabel, w.remainingPct]), [
        ['5小时', 92],
        ['周额度', 73],
    ]);

    const fallbackBothSub6h = telemetry.normalizeQuotaSnapshot({}, {
        response: {
            groups: [
                {
                    displayName: 'Gemini Models',
                    buckets: [
                        { bucketId: 's1', remainingFraction: 0.73, resetTime: Date.now() + 4 * 3600 * 1000 },
                        { bucketId: 's2', remainingFraction: 0.92, resetTime: Date.now() + 2 * 3600 * 1000 },
                    ],
                },
            ],
        },
    }, 'Gemini 4 Neon');
    assert.deepEqual(fallbackBothSub6h.activeWindows.map((w) => [w.windowLabel, w.remainingPct]), [
        ['5小时', 92],
        ['周额度', 73],
    ]);

    // 4) Duplicate top-level bucket without bucketId deduplicated against groups
    const dupTopSnap = telemetry.normalizeQuotaSnapshot({}, {
        response: {
            groups: [
                {
                    displayName: 'Gemini Models',
                    buckets: [
                        { bucketId: 'g_5h', displayName: 'Five Hour Limit', remainingFraction: 0.92, resetTime: Date.now() + 3 * 3600 * 1000 },
                        { bucketId: 'g_wk', displayName: 'Weekly Limit', remainingFraction: 0.73, resetTime: Date.now() + 4 * 24 * 3600 * 1000 },
                    ],
                },
            ],
            buckets: [
                { displayName: 'Gemini Models 5-hour limit', remainingFraction: 0.92, resetTime: Date.now() + 3 * 3600 * 1000 },
            ],
        },
    }, 'Gemini 4 Neon');
    assert.equal(dupTopSnap.activeWindows.length, 2);
    assert.deepEqual(dupTopSnap.activeWindows.map((w) => w.windowLabel), ['5小时', '周额度']);
});

test('non-destructive temp ASAR patch and strip round-trip preserves syntax and unpacked count', { skip: !fs.existsSync(LIVE_ASAR) }, () => {
    const patchSource = fs.readFileSync(path.join(ROOT_DIR, 'patch_theme.js'), 'utf8');
    // Extract pure ASAR helpers by requiring/evaluating non-CLI path in temp script is overkill; inspect patch_theme.js syntax + verify CSS
    assert.doesNotThrow(() => new vm.Script(patchSource));

    // Read current app.asar header & test patching dist/main.js and dist/preload.js on a temp copy
    const tmpAsar = path.join(os.tmpdir(), `codex_test_${process.pid}_${Date.now()}.asar`);
    fs.copyFileSync(LIVE_ASAR, tmpAsar);
    try {
        // Use patchAsarInPlace logic dynamically via vm? Better: require after patching patch_theme exports or run node helper
        const { parseArgs, readAsarHeader, readAsarFile, patchAsarInPlace, buildInjection, buildMainHotCssInjection, stripCodexTheme, stripMainHotCss, inspectAsar } = require('../patch_theme.js');
        if (typeof patchAsarInPlace === 'function') {
            const css = fs.readFileSync(path.join(ROOT_DIR, 'codex_theme.css'), 'utf8');
            const origPreload = stripCodexTheme(readAsarFile(tmpAsar, 'dist/preload.js').toString('utf8'));
            const origMain = stripMainHotCss(readAsarFile(tmpAsar, 'dist/main.js').toString('utf8'));
            const beforeInfo = inspectAsar(tmpAsar);

            assert.equal(parseArgs([]).noTheme, false);
            assert.equal(parseArgs(['--no-theme']).noTheme, true);
            assert.equal(parseArgs(['--rail-only']).noTheme, true);
            assert.equal(parseArgs(['--no-theme', '--with-theme']).noTheme, false);

            // 1) Opt-in --no-theme rail-only mode: preserves native Antigravity UI, injects telemetry rail + dedupe style only
            const railOnlyInject = buildInjection('', null, { noTheme: true });
            assert.ok(railOnlyInject.includes('codex-telemetry-rail-dedupe'));
            assert.ok(railOnlyInject.includes('`剩 ${w.remainingPct}%`'));
            assert.equal(railOnlyInject.includes('已用 ${'), false);
            assert.equal(railOnlyInject.includes('已用 —'), false);
            assert.equal(railOnlyInject.includes('antigravity-codex-theme-patch'), false);
            assert.equal(railOnlyInject.includes('window:set-title-bar-overlay'), false);
            const railPreload = origPreload + railOnlyInject;
            const nextMain = origMain + buildMainHotCssInjection(null);
            new vm.Script(railPreload);
            new vm.Script(nextMain);

            patchAsarInPlace(tmpAsar, tmpAsar, {
                'dist/preload.js': railPreload,
                'dist/main.js': nextMain,
            });
            const railInfo = inspectAsar(tmpAsar);
            assert.equal(railInfo.syntaxValid, true);
            assert.equal(railInfo.hasCodexTheme, false);
            assert.equal(railInfo.hasTelemetryRail, true);
            assert.equal(railInfo.unpackedCount, beforeInfo.unpackedCount);

            // 2) Default full Codex theme + telemetry rail mode
            const nextPreload = origPreload + buildInjection(css, null, { noTheme: false });
            new vm.Script(nextPreload);
            patchAsarInPlace(tmpAsar, tmpAsar, {
                'dist/preload.js': nextPreload,
                'dist/main.js': nextMain,
            });
            const afterInfo = inspectAsar(tmpAsar);
            assert.equal(afterInfo.syntaxValid, true);
            assert.equal(afterInfo.hasCodexTheme, true);
            assert.equal(afterInfo.hasTelemetryRail, true);
            assert.equal(afterInfo.unpackedCount, beforeInfo.unpackedCount);

            // 3) Strip round-trip
            const strippedPreload = stripCodexTheme(readAsarFile(tmpAsar, 'dist/preload.js').toString('utf8'));
            const strippedMain = stripMainHotCss(readAsarFile(tmpAsar, 'dist/main.js').toString('utf8'));
            patchAsarInPlace(tmpAsar, tmpAsar, {
                'dist/preload.js': strippedPreload,
                'dist/main.js': strippedMain,
            });
            const cleanInfo = inspectAsar(tmpAsar);
            assert.equal(cleanInfo.syntaxValid, true);
            assert.equal(cleanInfo.hasCodexTheme, false);
            assert.equal(cleanInfo.hasTelemetryRail, false);
        }
    } finally {
        if (fs.existsSync(tmpAsar)) fs.unlinkSync(tmpAsar);
    }
});

test('codex:metrics-fallback handles pagination, offset-ignoring repeats, same-step rewrite, and concurrent endpoint switch', async () => {
    const handlers = new Map();
    const convId = '11111111-2222-3333-4444-555555555555';
    let lsPort = 1001;
    let mode = 'paginated';
    let summaryStatus = 'CASCADE_RUN_STATUS_IDLE';
    let summaryMod = '2026-12-12T00:00:01Z';
    let stepCount = 5;
    let firstPageHits = 0;

    const genA = {
        chatModel: {
            model: 'MODEL_A',
            streamingDuration: '2s',
            usage: { apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', inputTokens: '100', cacheReadTokens: '1000', outputTokens: '200' },
            chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: 1300, maxContextTokens: 100000 } },
        },
    };
    const genB = {
        chatModel: {
            model: 'MODEL_A',
            streamingDuration: '1s',
            usage: { apiProvider: 'API_PROVIDER_GOOGLE_GEMINI', inputTokens: '200', cacheReadTokens: '2000', outputTokens: '100' },
            chatStartMetadata: { contextWindowMetadata: { estimatedTokensUsed: 2300, maxContextTokens: 100000 } },
        },
    };

    let releaseOldPortScan = null;
    const oldPortGate = new Promise((r) => { releaseOldPortScan = r; });

    function fakeRequest(opts, cb) {
        const chunks = [];
        const listeners = new Map();
        const reqObj = {
            on(ev, fn) { listeners.set(ev, fn); },
            write(d) { chunks.push(Buffer.from(d)); },
            destroy() {},
            end() {
                const method = String(opts.path || '').split('/').pop();
                const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                const port = Number(opts.port);

                const reply = (obj) => {
                    const resHandlers = new Map();
                    const resObj = {
                        statusCode: 200,
                        on(ev, fn) { resHandlers.set(ev, fn); },
                        destroy() {},
                    };
                    cb(resObj);
                    queueMicrotask(() => {
                        if (resHandlers.get('data')) resHandlers.get('data')(Buffer.from(JSON.stringify(obj), 'utf8'));
                        if (resHandlers.get('end')) resHandlers.get('end')();
                    });
                };

                if (method === 'GetUserStatus') {
                    return reply({ userStatus: { cascadeModelConfigData: { clientModelConfigs: [{ label: 'Model A', modelId: 'MODEL_A' }] } } });
                }
                if (method === 'GetAllCascadeTrajectories') {
                    return reply({
                        trajectorySummaries: {
                            [convId]: { stepCount, status: summaryStatus, lastModifiedTime: summaryMod },
                        },
                    });
                }
                if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
                    assert.equal(body.includeMessages, false);
                    assert.equal('startIndex' in body, false);
                    if (mode === 'paginated') {
                        const off = Number(body.generatorMetadataOffset || 0);
                        if (off === 0) return reply({ generatorMetadata: [genA] });
                        if (off === 1) return reply({ generatorMetadata: [genB] });
                        return reply({ generatorMetadata: [] });
                    }
                    if (mode === 'ignore-offset') {
                        firstPageHits++;
                        return reply({ generatorMetadata: [genA, genB] });
                    }
                    if (mode === 'rewritten') {
                        const off = Number(body.generatorMetadataOffset || 0);
                        const editedA = JSON.parse(JSON.stringify(genA));
                        editedA.chatModel.usage.cacheReadTokens = '5000';
                        if (off === 0) return reply({ generatorMetadata: [editedA] });
                        if (off === 1) return reply({ generatorMetadata: [genB] });
                        return reply({ generatorMetadata: [] });
                    }
                    if (mode === 'concurrent-switch') {
                        const off = Number(body.generatorMetadataOffset || 0);
                        if (port === 1001) {
                            void oldPortGate.then(() => {
                                if (off === 0) reply({ generatorMetadata: [genA] });
                                else reply({ generatorMetadata: [] });
                            });
                            return;
                        }
                        if (off === 0) return reply({ generatorMetadata: [genB] });
                        return reply({ generatorMetadata: [] });
                    }
                }
                reply({});
            },
        };
        return reqObj;
    }

    const fakeRequire = (id) => {
        if (id === 'electron') {
            return {
                ipcMain: {
                    removeHandler(ch) { handlers.delete(ch); },
                    handle(ch, fn) { handlers.set(ch, fn); },
                },
            };
        }
        if (id === 'fs') return fs;
        if (id === 'http' || id === 'https') return { request: fakeRequest };
        if (id === './languageServer') {
            return {
                getLsPort: () => lsPort,
                getLsCsrfToken: () => 'test-csrf',
                getLsProcess: () => null,
            };
        }
        throw new Error('Unexpected require: ' + id);
    };

    const mainSrc = telemetry.buildMainTelemetryInjection(null);
    vm.runInNewContext(mainSrc, {
        require: fakeRequire,
        console,
        setTimeout,
        clearTimeout,
        Promise,
        Map,
        Set,
        URL,
        Buffer,
        Date,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        JSON,
        RegExp,
        Error,
    });

    const invokeMetrics = (force) => handlers.get('codex:metrics-fallback')(
        { senderFrame: { url: 'http://127.0.0.1:3000/' } },
        convId,
        Boolean(force)
    );

    // 1) Normal multi-page pagination
    const r1 = await invokeMetrics(true);
    assert.equal(r1.status, 'ready');
    assert.equal(r1.cache.session.requests, 2);
    assert.equal(r1.cache.session.readTokens, 3000);

    // 2) Offset-ignoring RPC across incremental refreshes must NOT accumulate duplicates
    mode = 'ignore-offset';
    stepCount = 6;
    const r2 = await invokeMetrics(true);
    assert.equal(r2.cache.session.requests, 2);
    stepCount = 7;
    const r3 = await invokeMetrics(true);
    assert.equal(r3.cache.session.requests, 2);
    assert.ok(firstPageHits >= 2);

    // 3) Same stepCount rewrite with changed lastModifiedTime rescans from 0
    mode = 'rewritten';
    summaryMod = '2026-12-12T00:00:09Z';
    const r4 = await invokeMetrics(true);
    assert.equal(r4.cache.session.requests, 2);
    assert.equal(r4.cache.session.readTokens, 7000);

    // 4) Stale old-port scan finishing late after endpoint switch must NOT overwrite new-port cache
    mode = 'concurrent-switch';
    lsPort = 1001;
    stepCount = 8;
    summaryMod = '2026-12-12T00:00:10Z';
    const stalePromise = invokeMetrics(true);
    await new Promise((r) => setTimeout(r, 20));
    lsPort = 1002;
    const freshRes = await invokeMetrics(true);
    assert.equal(freshRes.context.usedTokens, 2300);
    releaseOldPortScan();
    const staleRes = await stalePromise;
    assert.equal(staleRes.context.usedTokens, 2300);
    const afterPoll = await invokeMetrics(false);
    assert.equal(afterPoll.context.usedTokens, 2300);
});
