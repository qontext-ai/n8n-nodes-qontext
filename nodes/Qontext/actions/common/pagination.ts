import {
	NodeOperationError,
	type DeclarativeRestApiSettings,
	type IExecutePaginationFunctions,
	type INodeExecutionData,
	type INodeProperties,
	type INodePropertyRouting,
	type PostReceiveAction,
} from 'n8n-workflow';

// Files and folders are listed by the same cursor-paginated contract, so the
// Return All / Limit / Cursor / Simplify controls are built once and reused.
//
// The list envelope is `{ object, url, hasMore, nextCursor, data }`. A short page
// does not mean the end: items the key may not read are dropped after the page is
// read, so `hasMore` is the only correct stop condition, never the item count.

// `cursorFilters` names the Filter By values that may carry a cursor. The API makes
// `path` mutually exclusive with `cursor` — it addresses at most one item, so its single
// page issues no cursor and one sent with it was invented or copied from another query.
// The other selectors page normally, so each caller passes its own list rather than the
// rule being restated here.
export function listProperties(
	resource: string,
	operation: string,
	cursorFilters: string[],
): INodeProperties[] {
	const show = { resource: [resource], operation: [operation] };

	return [
		{
			displayName: 'Return All',
			name: 'returnAll',
			type: 'boolean',
			default: false,
			description: 'Whether to return all results or only up to a given limit',
			displayOptions: { show },
			routing: {
				// Switches on the operation's pagination. Off, the request is sent once.
				send: {
					paginate: '={{$value}}',
				},
			},
		},
		{
			displayName: 'Limit',
			name: 'limit',
			type: 'number',
			default: 50,
			description: 'Max number of results to return',
			typeOptions: {
				minValue: 1,
				maxValue: 1000,
			},
			displayOptions: { show: { ...show, returnAll: [false] } },
			routing: {
				send: {
					type: 'query',
					property: 'limit',
					value: '={{$value}}',
				},
				output: {
					maxResults: '={{$value}}',
				},
			},
		},
		{
			displayName: 'Cursor',
			name: 'cursor',
			type: 'string',
			default: '',
			placeholder: 'e.g. c_9f2k1x8b3m7q0v',
			description:
				'A nextCursor from an earlier page. Opaque: echo it back, never construct one. Changing a filter invalidates it, so start again from the first page.',
			displayOptions: {
				show: { ...show, returnAll: [false], filterBy: cursorFilters },
			},
			routing: {
				send: {
					type: 'query',
					property: 'cursor',
					// The filter this cannot combine with is gated above, so what is left here
					// is the empty field: unset it would send `cursor=`, which is not a cursor
					// this API issued and is rejected as malformed rather than read as absent.
					value: '={{ $value || undefined }}',
				},
			},
		},
		{
			displayName: 'Simplify',
			name: 'simplify',
			type: 'boolean',
			default: true,
			description: 'Whether to return a simplified version of the response instead of the raw data',
			displayOptions: { show },
			routing: {
				output: {
					postReceive: [
						{
							type: 'rootProperty',
							// Off, the raw envelope comes through so hasMore and nextCursor stay reachable.
							enabled: '={{$value}}',
							properties: {
								property: 'data',
							},
						},
					],
				},
			},
		},
	];
}

// n8n's generic declarative pagination does not detect cursor loops. A supported
// pagination callback keeps history local to this input item, without imposing a
// page cap or treating permission-filtered empty pages as completion.
async function paginateList(
	this: IExecutePaginationFunctions,
	requestData: DeclarativeRestApiSettings.ResultOptions,
): Promise<INodeExecutionData[]> {
	const seenCursors = new Set<string>();
	const initialCursor = requestData.options.qs?.cursor;
	if (typeof initialCursor === 'string' && initialCursor.trim()) seenCursors.add(initialCursor);

	let nextCursor: string | undefined;
	let captured = false;
	const captureCursor: PostReceiveAction = async function (items, response) {
		captured = true;
		const body = response.body as {
			hasMore?: unknown;
			nextCursor?: unknown;
			data?: unknown;
		} | null;
		if (
			typeof body !== 'object' ||
			body === null ||
			typeof body.hasMore !== 'boolean' ||
			!Array.isArray(body.data)
		) {
			throw new NodeOperationError(this.getNode(), 'Invalid list response from Qontext', {
				description:
					'Expected a list envelope with a boolean hasMore flag and a data array. Check the credential Base URL, or run the operation again.',
			});
		}
		if (!body.hasMore) {
			nextCursor = undefined;
			return items;
		}

		const cursor = body.nextCursor;
		if (typeof cursor !== 'string' || !cursor.trim()) {
			throw new NodeOperationError(this.getNode(), 'Missing or invalid pagination cursor', {
				description:
					'Qontext reported more pages without a valid nextCursor. The list may be incomplete. Run the operation again from the first page.',
			});
		}
		if (seenCursors.has(cursor)) {
			throw new NodeOperationError(this.getNode(), 'Repeated pagination cursor', {
				description:
					'Qontext returned a nextCursor already seen in this list. Pagination stopped to avoid requesting the same pages again. Run the operation again from the first page.',
			});
		}
		seenCursors.add(cursor);
		nextCursor = cursor;
		return items;
	};

	// makeRoutingRequest applies the original requestData's postReceive actions.
	// Capture the raw envelope before Simplify can remove it, and leave all output
	// processing to n8n. Restore the actions even when a request or validation fails.
	const postReceive = requestData.postReceive;
	const baseOptions = { ...requestData.options };
	const baseHeaders = requestData.options.headers
		? { ...requestData.options.headers }
		: undefined;
	const baseQs = { ...requestData.options.qs };
	requestData.postReceive = [
		{ data: { parameterValue: undefined }, actions: [captureCursor] },
		...postReceive,
	];
	const results: INodeExecutionData[] = [];
	let options = {
		...baseOptions,
		...(baseHeaders ? { headers: { ...baseHeaders } } : {}),
		qs: { ...baseQs },
	};
	try {
		do {
			captured = false;
			nextCursor = undefined;
			results.push(...await this.makeRoutingRequest({ ...requestData, options }));
			if (!captured) {
				throw new NodeOperationError(
					this.getNode(),
					'Pagination response could not be inspected',
				);
			}
			// Preserve the complete original query on every page; only cursor changes.
			options = {
				...baseOptions,
				...(baseHeaders ? { headers: { ...baseHeaders } } : {}),
				qs: { ...baseQs, cursor: nextCursor },
			};
		} while (nextCursor !== undefined);
		return results;
	} finally {
		requestData.postReceive = postReceive;
	}
}

export const listRouting: Pick<INodePropertyRouting, 'operations'> = {
	operations: { pagination: paginateList },
};
