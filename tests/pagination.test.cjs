const assert = require("node:assert/strict");
const { mkdtempSync, rmSync } = require("node:fs");
const http = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { after, test } = require("node:test");

// n8n initializes instance settings when it constructs an execution context.
// Keep the real user's configuration out of the test environment.
const userFolder = mkdtempSync(join(tmpdir(), "qontext-pagination-test-"));
process.env.N8N_USER_FOLDER = userFolder;
process.env.N8N_ENCRYPTION_KEY = "qontext-pagination-test-only";
after(() => rmSync(userFolder, { recursive: true, force: true }));

const { Workflow } = require("n8n-workflow");
const { RoutingNode } = require("n8n-core/dist/execution-engine/routing-node");
const { Qontext } = require("../dist/nodes/Qontext/Qontext.node");
const {
  QontextApi,
} = require("../dist/credentials/QontextApi.credentials");
const {
  listRouting,
} = require("../dist/nodes/Qontext/actions/common/pagination");

// Execute n8n's routing, expressions and postReceive processing. Only the HTTP
// boundary is replaced unless testing the real loopback HTTP transport below.
// The request budget belongs to the test, not the node.
function execution(
  parameters,
  respond,
  items = [{ json: {} }],
  { maxRequests = 12, nodeOverrides = {} } = {},
) {
  const nodeType = new Qontext();
  const node = {
    id: "qontext-test",
    name: "Qontext",
    type: "qontext",
    typeVersion: 1,
    position: [0, 0],
    parameters: {
      resource: "file",
      operation: "getAll",
      returnAll: true,
      simplify: true,
      filterBy: "none",
      ...parameters,
    },
    ...nodeOverrides,
  };
  const workflow = new Workflow({
    nodes: [node],
    connections: {},
    active: false,
    nodeTypes: { getByNameAndVersion: () => nodeType },
  });
  const context = {
    node,
    nodeType,
    workflow,
    mode: "manual",
    runIndex: 0,
    connectionInputData: items,
    inputData: { main: [items] },
    runExecutionData: { resultData: { runData: {} } },
    executeData: { data: { main: [items] }, node, source: null },
    additionalData: {},
    getExecutionCancelSignal: () => undefined,
    getNodeParameter: () => ({}),
  };
  const routing = new RoutingNode(context, nodeType, {
    type: "qontextApi",
    data: { baseUrl: "https://mock.invalid", xApiKey: "test-only" },
  });
  const requests = [];
  routing.rawRoutingRequest = async (single, requestData) => {
    const request = structuredClone(requestData.options);
    requests.push({ ...request, itemIndex: single.getItemIndex() });
    assert.ok(
      requests.length <= maxRequests,
      "test request budget exhausted: pagination did not terminate",
    );
    return {
      body: await respond(request, single.getItemIndex()),
      headers: {},
      statusCode: 200,
    };
  };
  return { run: () => routing.runNode(), requests };
}

const page = (nextCursor, data = []) => ({
  object: "list",
  url: "/v1/files",
  hasMore: nextCursor !== null,
  nextCursor,
  data,
});

for (const resource of ["file", "folder"]) {
  for (const simplify of [true, false]) {
    test(`${resource}, simplify=${simplify}: rejects a repeated cursor even when page data changes`, async () => {
      let index = 0;
      const run = execution({ resource, simplify }, () =>
        page("c_repeat", [{ id: `item_${index++}` }]),
      );
      await assert.rejects(run.run(), /repeated.*cursor/i);
      assert.equal(run.requests.length, 2);
    });

    test(`${resource}, simplify=${simplify}: rejects a cursor cycle`, async () => {
      let index = 0;
      const run = execution({ resource, simplify }, () =>
        page(["c_a", "c_b", "c_a"][index++ % 3]),
      );
      await assert.rejects(run.run(), /repeated.*cursor/i);
      assert.equal(run.requests.length, 3);
    });

    test(`${resource}, simplify=${simplify}: rejects a non-initial lasso cursor cycle`, async () => {
      const cursors = ["c_1", "c_2", "c_3", "c_4", "c_2"];
      let index = 0;
      const run = execution({ resource, simplify }, () =>
        page(cursors[index++ % cursors.length], [{ id: `p_${index}` }]),
      );
      await assert.rejects(run.run(), /repeated.*cursor/i);
      assert.equal(run.requests.length, 5);
    });

    test(`${resource}, simplify=${simplify}: follows consecutive empty and short pages to completion`, async () => {
      const pages = [
        page("c_a"),
        page("c_b"),
        page("c_c", [{ id: "first" }]),
        page(null, [{ id: "last" }]),
      ];
      let index = 0;
      const run = execution({ resource, simplify }, () => pages[index++]);
      const [output] = await run.run();
      assert.deepEqual(
        output.map((item) => item.json),
        simplify ? [{ id: "first" }, { id: "last" }] : pages,
      );
      assert.deepEqual(
        run.requests.map((request) => request.qs.cursor),
        [undefined, "c_a", "c_b", "c_c"],
      );
    });

    test(`${resource}, simplify=${simplify}: completes an all-empty multi-page walk without phantom items`, async () => {
      const pages = [page("c_a", []), page("c_b", []), page(null, [])];
      let index = 0;
      const run = execution({ resource, simplify }, () => pages[index++]);
      const [output] = await run.run();
      assert.deepEqual(
        output.map((item) => item.json),
        simplify ? [] : pages,
      );
      assert.equal(run.requests.length, 3);
    });
  }

  test(`${resource}: completes a 50-page large result set with no arbitrary page cap`, async () => {
    const totalPages = 50;
    let index = 0;
    const expected = [];
    const run = execution(
      { resource, simplify: true },
      () => {
        const current = ++index;
        const items =
          current % 5 === 0
            ? []
            : [{ id: `doc_${current}_a` }, { id: `doc_${current}_b` }];
        expected.push(...items);
        return page(current < totalPages ? `c_${current}` : null, items);
      },
      [{ json: {} }],
      { maxRequests: 60 },
    );
    const [output] = await run.run();
    assert.equal(run.requests.length, totalPages);
    assert.deepEqual(
      output.map((item) => item.json),
      expected,
    );
  });

  for (const nextCursor of [
    undefined,
    null,
    "",
    "   ",
    "\t\n",
    42,
    false,
    {},
    [],
  ]) {
    test(`${resource}: rejects hasMore=true with invalid nextCursor=${JSON.stringify(nextCursor)}`, async () => {
      const run = execution({ resource }, () => ({
        ...page(null),
        hasMore: true,
        nextCursor,
      }));
      await assert.rejects(run.run(), /missing or invalid.*cursor/i);
      assert.equal(run.requests.length, 1);
    });
  }

  for (const [label, malformed] of [
    ["null body", null],
    ["undefined body", undefined],
    ["HTML 200 body", "<!DOCTYPE html><html><body>Qontext</body></html>"],
    ["bare array body", []],
    [
      "missing hasMore",
      { object: "list", url: "/v1/files", nextCursor: "c_2", data: [{ id: "2" }] },
    ],
    [
      "string hasMore",
      {
        object: "list",
        url: "/v1/files",
        hasMore: "true",
        nextCursor: "c_2",
        data: [{ id: "2" }],
      },
    ],
    [
      "missing data array",
      { object: "list", url: "/v1/files", hasMore: false, nextCursor: null },
    ],
    [
      "null data field",
      {
        object: "list",
        url: "/v1/files",
        hasMore: false,
        nextCursor: null,
        data: null,
      },
    ],
  ]) {
    test(`${resource}: rejects malformed page-2 list envelope (${label}) instead of silently truncating`, async () => {
      let index = 0;
      const run = execution({ resource }, () =>
        index++ === 0 ? page("c_1", [{ id: "1" }]) : malformed,
      );
      await assert.rejects(run.run(), /invalid list response/i);
      assert.equal(run.requests.length, 2);
    });
  }

  test(`${resource}: hasMore=false stops even if a stale cursor remains`, async () => {
    let index = 0;
    const run = execution({ resource }, () => ({
      ...page("c_a", [{ id: ++index }]),
      hasMore: index === 1,
    }));
    assert.equal((await run.run())[0].length, 2);
    assert.equal(run.requests.length, 2);
  });

  for (const simplify of [true, false]) {
    test(`${resource}, simplify=${simplify}: Return All off sends one manual page and preserves Limit`, async () => {
      const body = page("c_next", [{ id: "a" }, { id: "b" }, { id: "c" }]);
      const run = execution(
        { resource, simplify, returnAll: false, limit: 2, cursor: "c_resume" },
        () => body,
      );
      assert.deepEqual(
        (await run.run())[0].map((item) => item.json),
        simplify ? body.data.slice(0, 2) : [body],
      );
      assert.equal(run.requests.length, 1);
      assert.equal(run.requests[0].qs.cursor, "c_resume");
      assert.equal(run.requests[0].qs.limit, 2);
    });
  }

  test(`${resource}: Return All off with empty Cursor omits cursor query parameter`, async () => {
    const run = execution(
      { resource, returnAll: false, limit: 10, cursor: "" },
      () => page(null, [{ id: "a" }]),
    );
    await run.run();
    assert.equal(run.requests.length, 1);
    assert.equal(run.requests[0].qs.cursor, undefined);
  });

  for (const [filterBy, parameters, query] of [
    ["none", {}, {}],
    [
      "pathPrefix",
      { pathPrefix: "/support & policies" },
      { path_prefix: "/support & policies" },
    ],
    [
      resource === "file" ? "folderId" : "parentId",
      {
        [resource === "file" ? "folderId" : "parentId"]: {
          __rl: true,
          mode: "id",
          value: "dir_9f2k1x8b3m7q0v",
        },
      },
      { parent_id: "dir_9f2k1x8b3m7q0v" },
    ],
  ]) {
    test(`${resource}: preserves ${filterBy} across pages and ignores hidden stale parameters`, async () => {
      let index = 0;
      const run = execution(
        {
          resource,
          filterBy,
          path: "/stale.md",
          pathPrefix: "/stale",
          limit: 1,
          cursor: "c_stale",
          ...parameters,
        },
        () => page(++index < 3 ? `c_${index}` : null),
      );
      await run.run();
      assert.equal(run.requests.length, 3);
      for (const [pageIndex, request] of run.requests.entries()) {
        const defined = Object.fromEntries(
          Object.entries(request.qs).filter(([, value]) => value !== undefined),
        );
        assert.deepEqual(defined, {
          ...query,
          ...(pageIndex ? { cursor: `c_${pageIndex}` } : {}),
        });
      }
    });
  }

  test(`${resource}: an exact path is a single page and never receives a stale cursor`, async () => {
    const path = resource === "file" ? "/support/refunds.md" : "/support";
    const run = execution(
      { resource, filterBy: "path", path, cursor: "c_stale" },
      () => page(null),
    );
    await run.run();
    assert.equal(run.requests.length, 1);
    assert.equal(run.requests[0].qs.path, path);
    assert.equal(run.requests[0].qs.cursor, undefined);
  });
}

test("rejects an initial request cursor echoed back on page 1 and restores postReceive hooks", async () => {
  const paginate = listRouting?.operations?.pagination;
  assert.equal(typeof paginate, "function");

  const originalPostReceive = [{ data: { parameterValue: true }, actions: [] }];
  const requestData = {
    options: { method: "GET", url: "/v1/files", qs: { cursor: "c_initial" } },
    preSend: [],
    postReceive: originalPostReceive,
    requestOperations: {},
  };
  let calls = 0;
  const ctx = {
    getNode: () => ({ name: "Qontext", type: "qontext", typeVersion: 1 }),
    async makeRoutingRequest() {
      calls++;
      const response = {
        body: page("c_initial", [{ id: "1" }]),
        headers: {},
        statusCode: 200,
      };
      let items = [{ json: response.body }];
      for (const entry of requestData.postReceive) {
        for (const action of entry.actions) {
          items = await action.call(ctx, items, response);
        }
      }
      return items;
    },
  };

  await assert.rejects(
    paginate.call(ctx, requestData),
    /repeated pagination cursor/i,
  );
  assert.equal(calls, 1);
  assert.equal(requestData.postReceive, originalPostReceive);
});

test("cursor history is isolated across staggered concurrent input items and workflow executions", async () => {
  for (let executionIndex = 0; executionIndex < 2; executionIndex++) {
    const calls = [0, 0];
    const run = execution(
      { filterBy: "pathPrefix", pathPrefix: "={{ $json.prefix }}" },
      async (_, itemIndex) => {
        const step = ++calls[itemIndex];
        await new Promise((resolve) =>
          setTimeout(resolve, itemIndex === 0 ? 15 : 2),
        );
        return page(step < 3 ? `c_shared_${step}` : null, [
          { id: `${itemIndex}_${step}` },
        ]);
      },
      [{ json: { prefix: "/a" } }, { json: { prefix: "/b" } }],
    );
    const [output] = await run.run();
    assert.deepEqual(
      output.map((item) => item.json),
      [
        { id: "0_1" },
        { id: "0_2" },
        { id: "0_3" },
        { id: "1_1" },
        { id: "1_2" },
        { id: "1_3" },
      ],
    );
    for (const itemIndex of [0, 1]) {
      const requests = run.requests.filter(
        (request) => request.itemIndex === itemIndex,
      );
      assert.deepEqual(
        requests.map((request) => request.qs.cursor),
        [undefined, "c_shared_1", "c_shared_2"],
      );
      assert.ok(
        requests.every(
          (request) =>
            request.qs.path_prefix === (itemIndex === 0 ? "/a" : "/b"),
        ),
      );
    }
  }
});

test("continueOnFail isolates a pagination loop error on one input item from healthy sibling items", async () => {
  const calls = [0, 0];
  const run = execution(
    { filterBy: "pathPrefix", pathPrefix: "={{ $json.prefix }}" },
    (_, itemIndex) => {
      const step = ++calls[itemIndex];
      if (itemIndex === 0) {
        return page("c_stuck", [{ id: `bad_${step}` }]);
      }
      return page(step === 1 ? "c_ok" : null, [{ id: `good_${step}` }]);
    },
    [{ json: { prefix: "/broken" } }, { json: { prefix: "/healthy" } }],
    { nodeOverrides: { continueOnFail: true } },
  );

  const [output] = await run.run();
  assert.equal(output.length, 3);
  assert.match(String(output[0].error?.message), /repeated.*cursor/i);
  assert.deepEqual(
    output.slice(1).map((item) => item.json),
    [{ id: "good_1" }, { id: "good_2" }],
  );
  assert.equal(
    run.requests.filter((request) => request.itemIndex === 0).length,
    2,
  );
  assert.equal(
    run.requests.filter((request) => request.itemIndex === 1).length,
    2,
  );
});

test("an invalid/expired cursor error is propagated without retrying or restarting the query", async () => {
  let index = 0;
  const run = execution({}, () => {
    if (index++ === 0) return page("c_expired");
    throw Object.assign(
      new Error("invalid_cursor: start again from the first page"),
      { statusCode: 400 },
    );
  });
  await assert.rejects(run.run(), /invalid_cursor/);
  assert.deepEqual(
    run.requests.map((request) => request.qs.cursor),
    [undefined, "c_expired"],
  );
});

async function withMockQontextServer(handler, fn) {
  const wireRequests = [];
  const server = http.createServer((req, res) => {
    wireRequests.push({
      method: req.method,
      url: req.url,
      apiKey: req.headers["x-api-key"],
    });
    handler(req, res, wireRequests.length);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await fn(baseUrl, wireRequests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function realHttpExecution(baseUrl, parameters = {}) {
  const nodeType = new Qontext();
  const credType = new QontextApi();
  const items = [{ json: {} }];
  const node = {
    id: "qontext-http-test",
    name: "Qontext",
    type: "qontext",
    typeVersion: 1,
    position: [0, 0],
    parameters: {
      resource: "file",
      operation: "getAll",
      returnAll: true,
      simplify: true,
      filterBy: "pathPrefix",
      pathPrefix: "/support",
      ...parameters,
    },
  };
  const workflow = new Workflow({
    nodes: [node],
    connections: {},
    active: false,
    nodeTypes: { getByNameAndVersion: () => nodeType },
  });
  const credentialsHelper = {
    getParentTypes: () => [],
    preAuthentication: async () => undefined,
    authenticate: async (creds, _typeName, requestOptions) => {
      const resolved = workflow.expression.getParameterValue(
        credType.authenticate.properties,
        null,
        0,
        0,
        node.name,
        items,
        "internal",
        { $credentials: creds },
        undefined,
        false,
      );
      return {
        ...requestOptions,
        headers: { ...requestOptions.headers, ...resolved.headers },
      };
    },
  };
  const context = {
    node,
    nodeType,
    workflow,
    mode: "manual",
    runIndex: 0,
    connectionInputData: items,
    inputData: { main: [items] },
    runExecutionData: { resultData: { runData: {} } },
    executeData: { data: { main: [items] }, node, source: null },
    additionalData: { credentialsHelper },
    getExecutionCancelSignal: () => undefined,
    getNodeParameter: () => ({}),
  };
  return new RoutingNode(context, nodeType, {
    type: "qontextApi",
    data: { baseUrl, xApiKey: "qtx_test_key_local" },
  });
}

test("end-to-end HTTP smoke test: authenticates, serializes cursors cleanly, and walks empty intermediate pages", async () => {
  await withMockQontextServer(
    (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      const cursor = url.searchParams.get("cursor");
      res.writeHead(200, { "content-type": "application/json" });
      if (cursor === null) {
        res.end(JSON.stringify(page("c_wire_1", [{ id: "doc_page1" }])));
      } else if (cursor === "c_wire_1") {
        res.end(JSON.stringify(page("c_wire_2", [])));
      } else {
        res.end(JSON.stringify(page(null, [{ id: "doc_page3" }])));
      }
    },
    async (baseUrl, wireRequests) => {
      const routing = realHttpExecution(baseUrl);
      const [output] = await routing.runNode();
      assert.deepEqual(
        output.map((item) => item.json),
        [{ id: "doc_page1" }, { id: "doc_page3" }],
      );
      assert.deepEqual(wireRequests, [
        {
          method: "GET",
          url: "/v1/files?path_prefix=%2Fsupport",
          apiKey: "qtx_test_key_local",
        },
        {
          method: "GET",
          url: "/v1/files?path_prefix=%2Fsupport&cursor=c_wire_1",
          apiKey: "qtx_test_key_local",
        },
        {
          method: "GET",
          url: "/v1/files?path_prefix=%2Fsupport&cursor=c_wire_2",
          apiKey: "qtx_test_key_local",
        },
      ]);
    },
  );
});

test("end-to-end HTTP smoke test: stops repeated cursor over wire and surfaces 400 problem+json without retry", async () => {
  await withMockQontextServer(
    (_req, res, count) => {
      if (count > 5) {
        res.writeHead(500);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(page("c_wire_repeat", [{ id: `doc_${count}` }])));
    },
    async (baseUrl, wireRequests) => {
      const routing = realHttpExecution(baseUrl);
      await assert.rejects(routing.runNode(), /repeated pagination cursor/i);
      assert.equal(wireRequests.length, 2);
    },
  );

  await withMockQontextServer(
    (_req, res, count) => {
      if (count === 1) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(page("c_wire_expired", [{ id: "doc_1" }])));
        return;
      }
      res.writeHead(400, { "content-type": "application/problem+json" });
      res.end(
        JSON.stringify({
          type: "https://docs.qontext.ai/errors/invalid-cursor",
          title: "Invalid cursor",
          status: 400,
          code: "invalid_cursor",
          detail: "This cursor could not be read. Start again from the first page.",
          requestId: "req_test_1",
        }),
      );
    },
    async (baseUrl, wireRequests) => {
      const routing = realHttpExecution(baseUrl);
      await assert.rejects(routing.runNode(), /invalid_cursor|bad request|400/i);
      assert.equal(wireRequests.length, 2);
    },
  );
});
