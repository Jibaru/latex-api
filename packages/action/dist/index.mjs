import { appendFileSync, promises } from "node:fs";
import path from "node:path";
import { createRequire } from "module";
import { EOL } from "node:os";
// ../sdk/dist/sdk.gen-BrLVDZXP.mjs
const jsonBodySerializer = { bodySerializer: (body) => JSON.stringify(body, (_key, value) => typeof value === "bigint" ? value.toString() : value) };
function createSseClient({ onRequest, onSseError, onSseEvent, responseTransformer, responseValidator, sseDefaultRetryDelay, sseMaxRetryAttempts, sseMaxRetryDelay, sseSleepFn, url, ...options }) {
	let lastEventId;
	const sleep = sseSleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
	const createStream = async function* () {
		let retryDelay = sseDefaultRetryDelay ?? 3e3;
		let attempt = 0;
		const signal = options.signal ?? new AbortController().signal;
		while (true) {
			if (signal.aborted) break;
			attempt++;
			const headers = options.headers instanceof Headers ? options.headers : new Headers(options.headers);
			if (lastEventId !== void 0) headers.set("Last-Event-ID", lastEventId);
			try {
				const requestInit = {
					redirect: "follow",
					...options,
					body: options.serializedBody,
					headers,
					signal
				};
				let request = new Request(url, requestInit);
				if (onRequest) request = await onRequest(url, requestInit);
				const response = await (options.fetch ?? globalThis.fetch)(request);
				if (!response.ok) throw new Error(`SSE failed: ${response.status} ${response.statusText}`);
				if (!response.body) throw new Error("No body in SSE response");
				const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
				let buffer = "";
				const abortHandler = () => {
					try {
						reader.cancel();
					} catch {}
				};
				signal.addEventListener("abort", abortHandler);
				try {
					while (true) {
						const { done, value } = await reader.read();
						if (done) break;
						buffer += value;
						buffer = buffer.replace(/\r\n?/g, "\n");
						const chunks = buffer.split("\n\n");
						buffer = chunks.pop() ?? "";
						for (const chunk of chunks) {
							const lines = chunk.split("\n");
							const dataLines = [];
							let eventName;
							for (const line of lines) if (line.startsWith("data:")) dataLines.push(line.replace(/^data:\s*/, ""));
							else if (line.startsWith("event:")) eventName = line.replace(/^event:\s*/, "");
							else if (line.startsWith("id:")) lastEventId = line.replace(/^id:\s*/, "");
							else if (line.startsWith("retry:")) {
								const parsed = Number.parseInt(line.replace(/^retry:\s*/, ""), 10);
								if (!Number.isNaN(parsed)) retryDelay = parsed;
							}
							let data;
							let parsedJson = false;
							if (dataLines.length) {
								const rawData = dataLines.join("\n");
								try {
									data = JSON.parse(rawData);
									parsedJson = true;
								} catch {
									data = rawData;
								}
							}
							if (parsedJson) {
								if (responseValidator) await responseValidator(data);
								if (responseTransformer) data = await responseTransformer(data);
							}
							onSseEvent?.({
								data,
								event: eventName,
								id: lastEventId,
								retry: retryDelay
							});
							if (dataLines.length) yield data;
						}
					}
				} finally {
					signal.removeEventListener("abort", abortHandler);
					reader.releaseLock();
				}
				break;
			} catch (error) {
				onSseError?.(error);
				if (sseMaxRetryAttempts !== void 0 && attempt >= sseMaxRetryAttempts) break;
				const backoff = Math.min(retryDelay * 2 ** (attempt - 1), sseMaxRetryDelay ?? 3e4);
				await sleep(backoff);
			}
		}
	};
	return { stream: createStream() };
}
const separatorArrayExplode = (style) => {
	switch (style) {
		case "label": return ".";
		case "matrix": return ";";
		case "simple": return ",";
		default: return "&";
	}
};
const separatorArrayNoExplode = (style) => {
	switch (style) {
		case "form": return ",";
		case "pipeDelimited": return "|";
		case "spaceDelimited": return "%20";
		default: return ",";
	}
};
const separatorObjectExplode = (style) => {
	switch (style) {
		case "label": return ".";
		case "matrix": return ";";
		case "simple": return ",";
		default: return "&";
	}
};
const serializeArrayParam = ({ allowReserved, explode, name, style, value }) => {
	if (!explode) {
		const joinedValues = (allowReserved ? value : value.map((v) => encodeURIComponent(v))).join(separatorArrayNoExplode(style));
		switch (style) {
			case "label": return `.${joinedValues}`;
			case "matrix": return `;${name}=${joinedValues}`;
			case "simple": return joinedValues;
			default: return `${name}=${joinedValues}`;
		}
	}
	const separator = separatorArrayExplode(style);
	const joinedValues = value.map((v) => {
		if (style === "label" || style === "simple") return allowReserved ? v : encodeURIComponent(v);
		return serializePrimitiveParam({
			allowReserved,
			name,
			value: v
		});
	}).join(separator);
	return style === "label" || style === "matrix" ? separator + joinedValues : joinedValues;
};
const serializePrimitiveParam = ({ allowReserved, name, value }) => {
	if (value === void 0 || value === null) return "";
	if (typeof value === "object") throw new Error("Deeply-nested arrays/objects aren’t supported. Provide your own `querySerializer()` to handle these.");
	return `${name}=${allowReserved ? value : encodeURIComponent(value)}`;
};
const serializeObjectParam = ({ allowReserved, explode, name, style, value, valueOnly }) => {
	if (value instanceof Date) return valueOnly ? value.toISOString() : `${name}=${value.toISOString()}`;
	if (style !== "deepObject" && !explode) {
		let values = [];
		Object.entries(value).forEach(([key, v]) => {
			values = [
				...values,
				key,
				allowReserved ? v : encodeURIComponent(v)
			];
		});
		const joinedValues = values.join(",");
		switch (style) {
			case "form": return `${name}=${joinedValues}`;
			case "label": return `.${joinedValues}`;
			case "matrix": return `;${name}=${joinedValues}`;
			default: return joinedValues;
		}
	}
	const separator = separatorObjectExplode(style);
	const joinedValues = Object.entries(value).map(([key, v]) => serializePrimitiveParam({
		allowReserved,
		name: style === "deepObject" ? `${name}[${key}]` : key,
		value: v
	})).join(separator);
	return style === "label" || style === "matrix" ? separator + joinedValues : joinedValues;
};
const PATH_PARAM_RE = /\{[^{}]+\}/g;
const defaultPathSerializer = ({ path, url: _url }) => {
	let url = _url;
	const matches = _url.match(PATH_PARAM_RE);
	if (matches) for (const match of matches) {
		let explode = false;
		let name = match.substring(1, match.length - 1);
		let style = "simple";
		if (name.endsWith("*")) {
			explode = true;
			name = name.substring(0, name.length - 1);
		}
		if (name.startsWith(".")) {
			name = name.substring(1);
			style = "label";
		} else if (name.startsWith(";")) {
			name = name.substring(1);
			style = "matrix";
		}
		const value = path[name];
		if (value === void 0 || value === null) continue;
		if (Array.isArray(value)) {
			url = url.replace(match, serializeArrayParam({
				explode,
				name,
				style,
				value
			}));
			continue;
		}
		if (typeof value === "object") {
			url = url.replace(match, serializeObjectParam({
				explode,
				name,
				style,
				value,
				valueOnly: true
			}));
			continue;
		}
		if (style === "matrix") {
			url = url.replace(match, `;${serializePrimitiveParam({
				name,
				value
			})}`);
			continue;
		}
		const replaceValue = encodeURIComponent(style === "label" ? `.${value}` : value);
		url = url.replace(match, replaceValue);
	}
	return url;
};
const getUrl = ({ baseUrl, path, query, querySerializer, url: _url }) => {
	const pathUrl = _url.startsWith("/") ? _url : `/${_url}`;
	let url = (baseUrl ?? "") + pathUrl;
	if (path) url = defaultPathSerializer({
		path,
		url
	});
	let search = query ? querySerializer(query) : "";
	if (search.startsWith("?")) search = search.substring(1);
	if (search) url += `?${search}`;
	return url;
};
function getValidRequestBody(options) {
	const hasBody = options.body !== void 0;
	if (hasBody && options.bodySerializer) {
		if ("serializedBody" in options) return options.serializedBody !== void 0 && options.serializedBody !== "" ? options.serializedBody : null;
		return options.body !== "" ? options.body : null;
	}
	if (hasBody) return options.body;
}
const getAuthToken = async (auth, callback) => {
	const token = typeof callback === "function" ? await callback(auth) : callback;
	if (!token) return;
	if (auth.scheme === "bearer") return `Bearer ${token}`;
	if (auth.scheme === "basic") return `Basic ${btoa(token)}`;
	return token;
};
const createQuerySerializer = ({ parameters = {}, ...args } = {}) => {
	const querySerializer = (queryParams) => {
		const search = [];
		if (queryParams && typeof queryParams === "object") for (const name in queryParams) {
			const value = queryParams[name];
			if (value === void 0 || value === null) continue;
			const options = parameters[name] || args;
			if (Array.isArray(value)) {
				const serializedArray = serializeArrayParam({
					allowReserved: options.allowReserved,
					explode: true,
					name,
					style: "form",
					value,
					...options.array
				});
				if (serializedArray) search.push(serializedArray);
			} else if (typeof value === "object") {
				const serializedObject = serializeObjectParam({
					allowReserved: options.allowReserved,
					explode: true,
					name,
					style: "deepObject",
					value,
					...options.object
				});
				if (serializedObject) search.push(serializedObject);
			} else {
				const serializedPrimitive = serializePrimitiveParam({
					allowReserved: options.allowReserved,
					name,
					value
				});
				if (serializedPrimitive) search.push(serializedPrimitive);
			}
		}
		return search.join("&");
	};
	return querySerializer;
};
/**
* Infers parseAs value from provided Content-Type header.
*/
const getParseAs = (contentType) => {
	if (!contentType) return "stream";
	const cleanContent = contentType.split(";")[0]?.trim();
	if (!cleanContent) return;
	if (cleanContent.startsWith("application/json") || cleanContent.endsWith("+json")) return "json";
	if (cleanContent === "multipart/form-data") return "formData";
	if ([
		"application/",
		"audio/",
		"image/",
		"video/"
	].some((type) => cleanContent.startsWith(type))) return "blob";
	if (cleanContent.startsWith("text/")) return "text";
};
const checkForExistence = (options, name) => {
	if (!name) return false;
	if (options.headers.has(name) || options.query?.[name] || options.headers.get("Cookie")?.includes(`${name}=`)) return true;
	return false;
};
async function setAuthParams(options) {
	for (const auth of options.security ?? []) {
		if (checkForExistence(options, auth.name)) continue;
		const token = await getAuthToken(auth, options.auth);
		if (!token) continue;
		const name = auth.name ?? "Authorization";
		switch (auth.in) {
			case "query":
				if (!options.query) options.query = {};
				options.query[name] = token;
				break;
			case "cookie":
				options.headers.append("Cookie", `${name}=${token}`);
				break;
			default: options.headers.set(name, token);
		}
	}
}
const buildUrl = (options) => getUrl({
	baseUrl: options.baseUrl,
	path: options.path,
	query: options.query,
	querySerializer: typeof options.querySerializer === "function" ? options.querySerializer : createQuerySerializer(options.querySerializer),
	url: options.url
});
const mergeConfigs = (a, b) => {
	const config = {
		...a,
		...b
	};
	if (config.baseUrl?.endsWith("/")) config.baseUrl = config.baseUrl.substring(0, config.baseUrl.length - 1);
	config.headers = mergeHeaders(a.headers, b.headers);
	return config;
};
const headersEntries = (headers) => {
	const entries = [];
	headers.forEach((value, key) => {
		entries.push([key, value]);
	});
	return entries;
};
const mergeHeaders = (...headers) => {
	const mergedHeaders = new Headers();
	for (const header of headers) {
		if (!header) continue;
		const iterator = header instanceof Headers ? headersEntries(header) : Object.entries(header);
		for (const [key, value] of iterator) if (value === null) mergedHeaders.delete(key);
		else if (Array.isArray(value)) for (const v of value) mergedHeaders.append(key, v);
		else if (value !== void 0) mergedHeaders.set(key, typeof value === "object" ? JSON.stringify(value) : value);
	}
	return mergedHeaders;
};
var Interceptors = class {
	fns = [];
	clear() {
		this.fns = [];
	}
	eject(id) {
		const index = this.getInterceptorIndex(id);
		if (this.fns[index]) this.fns[index] = null;
	}
	exists(id) {
		const index = this.getInterceptorIndex(id);
		return Boolean(this.fns[index]);
	}
	getInterceptorIndex(id) {
		if (typeof id === "number") return this.fns[id] ? id : -1;
		return this.fns.indexOf(id);
	}
	update(id, fn) {
		const index = this.getInterceptorIndex(id);
		if (this.fns[index]) {
			this.fns[index] = fn;
			return id;
		}
		return false;
	}
	use(fn) {
		this.fns.push(fn);
		return this.fns.length - 1;
	}
};
const createInterceptors = () => ({
	error: new Interceptors(),
	request: new Interceptors(),
	response: new Interceptors()
});
const defaultQuerySerializer = createQuerySerializer({
	allowReserved: false,
	array: {
		explode: true,
		style: "form"
	},
	object: {
		explode: true,
		style: "deepObject"
	}
});
const defaultHeaders = { "Content-Type": "application/json" };
const createConfig = (override = {}) => ({
	...jsonBodySerializer,
	headers: defaultHeaders,
	parseAs: "auto",
	querySerializer: defaultQuerySerializer,
	...override
});
const createClient = (config = {}) => {
	let _config = mergeConfigs(createConfig(), config);
	const getConfig = () => ({ ..._config });
	const setConfig = (config) => {
		_config = mergeConfigs(_config, config);
		return getConfig();
	};
	const interceptors = createInterceptors();
	const beforeRequest = async (options) => {
		const opts = {
			..._config,
			...options,
			fetch: options.fetch ?? _config.fetch ?? globalThis.fetch,
			headers: mergeHeaders(_config.headers, options.headers),
			serializedBody: void 0
		};
		if (opts.security) await setAuthParams(opts);
		if (opts.requestValidator) await opts.requestValidator(opts);
		if (opts.body !== void 0 && opts.bodySerializer) opts.serializedBody = opts.bodySerializer(opts.body);
		if (opts.body === void 0 || opts.serializedBody === "") opts.headers.delete("Content-Type");
		const resolvedOpts = opts;
		return {
			opts: resolvedOpts,
			url: buildUrl(resolvedOpts)
		};
	};
	const request = async (options) => {
		const throwOnError = options.throwOnError ?? _config.throwOnError;
		const responseStyle = options.responseStyle ?? _config.responseStyle;
		let request;
		let response;
		try {
			const { opts, url } = await beforeRequest(options);
			const requestInit = {
				redirect: "follow",
				...opts,
				body: getValidRequestBody(opts)
			};
			request = new Request(url, requestInit);
			for (const fn of interceptors.request.fns) if (fn) request = await fn(request, opts);
			const _fetch = opts.fetch;
			response = await _fetch(request);
			for (const fn of interceptors.response.fns) if (fn) response = await fn(response, request, opts);
			const result = {
				request,
				response
			};
			if (response.ok) {
				const parseAs = (opts.parseAs === "auto" ? getParseAs(response.headers.get("Content-Type")) : opts.parseAs) ?? "json";
				if (response.status === 204 || response.headers.get("Content-Length") === "0") {
					let emptyData;
					switch (parseAs) {
						case "arrayBuffer":
						case "blob":
						case "text":
							emptyData = await response[parseAs]();
							break;
						case "formData":
							emptyData = new FormData();
							break;
						case "stream":
							emptyData = response.body;
							break;
						default: emptyData = {};
					}
					return opts.responseStyle === "data" ? emptyData : {
						data: emptyData,
						...result
					};
				}
				let data;
				switch (parseAs) {
					case "arrayBuffer":
					case "blob":
					case "formData":
					case "text":
						data = await response[parseAs]();
						break;
					case "json": {
						const text = await response.text();
						data = text ? JSON.parse(text) : {};
						break;
					}
					case "stream": return opts.responseStyle === "data" ? response.body : {
						data: response.body,
						...result
					};
				}
				if (parseAs === "json") {
					if (opts.responseValidator) await opts.responseValidator(data);
					if (opts.responseTransformer) data = await opts.responseTransformer(data);
				}
				return opts.responseStyle === "data" ? data : {
					data,
					...result
				};
			}
			const textError = await response.text();
			let jsonError;
			try {
				jsonError = JSON.parse(textError);
			} catch {}
			throw jsonError ?? textError;
		} catch (error) {
			let finalError = error;
			for (const fn of interceptors.error.fns) if (fn) finalError = await fn(finalError, response, request, options);
			finalError = finalError || {};
			if (throwOnError) throw finalError;
			return responseStyle === "data" ? void 0 : {
				error: finalError,
				request,
				response
			};
		}
	};
	const makeMethodFn = (method) => (options) => request({
		...options,
		method
	});
	const makeSseFn = (method) => async (options) => {
		const { opts, url } = await beforeRequest(options);
		return createSseClient({
			...opts,
			body: opts.body,
			method,
			onRequest: async (url, init) => {
				let request = new Request(url, init);
				for (const fn of interceptors.request.fns) if (fn) request = await fn(request, opts);
				return request;
			},
			serializedBody: getValidRequestBody(opts),
			url
		});
	};
	const _buildUrl = (options) => buildUrl({
		..._config,
		...options
	});
	return {
		buildUrl: _buildUrl,
		connect: makeMethodFn("CONNECT"),
		delete: makeMethodFn("DELETE"),
		get: makeMethodFn("GET"),
		getConfig,
		head: makeMethodFn("HEAD"),
		interceptors,
		options: makeMethodFn("OPTIONS"),
		patch: makeMethodFn("PATCH"),
		post: makeMethodFn("POST"),
		put: makeMethodFn("PUT"),
		request,
		setConfig,
		sse: {
			connect: makeSseFn("CONNECT"),
			delete: makeSseFn("DELETE"),
			get: makeSseFn("GET"),
			head: makeSseFn("HEAD"),
			options: makeSseFn("OPTIONS"),
			patch: makeSseFn("PATCH"),
			post: makeSseFn("POST"),
			put: makeSseFn("PUT"),
			trace: makeSseFn("TRACE")
		},
		trace: makeMethodFn("TRACE")
	};
};
const client = createClient(createConfig({ baseUrl: "https://latex-api.crafter.run" }));
/**
* Effective server limits
*/
const getV1Limits = (options) => (options?.client ?? client).get({
	url: "/v1/limits",
	...options
});
/**
* Usage statistics
*/
const getV1Stats = (options) => (options?.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/stats",
	...options
});
/**
* Health check
*/
const getHealth = (options) => (options?.client ?? client).get({
	url: "/health",
	...options
});
/**
* Who am I
*
* Returns the identity behind the credential. Useful to validate a token.
*/
const getV1Me = (options) => (options?.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/me",
	...options
});
/**
* List your personal API tokens
*/
const getV1Tokens = (options) => (options?.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/tokens",
	...options
});
/**
* Create a personal API token
*
* The secret is returned once. Tokens last until revoked or until `expiresInDays`.
*/
const postV1Tokens = (options) => (options.client ?? client).post({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/tokens",
	...options,
	headers: {
		"Content-Type": "application/json",
		...options.headers
	}
});
/**
* Revoke a personal API token
*/
const deleteV1TokensById = (options) => (options.client ?? client).delete({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/tokens/{id}",
	...options
});
/**
* List your recent jobs
*/
const getV1Jobs = (options) => (options?.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/jobs",
	...options
});
/**
* Start a CLI sign-in (device flow)
*
* Returns a `userCode` to show in the terminal and a `deviceCode` to poll with. The user approves at `verificationUriComplete` while signed in.
*/
const postV1AuthDevice = (options) => (options?.client ?? client).post({
	url: "/v1/auth/device",
	...options,
	headers: {
		"Content-Type": "application/json",
		...options?.headers
	}
});
/**
* Exchange an approved device code for a token
*
* Poll every `interval` seconds. While pending the response is 428 with code `authorization_pending` (or `slow_down`). Denied → 400 `access_denied`; expired or reused → 400 `expired_token`.
*/
const postV1AuthDeviceToken = (options) => (options.client ?? client).post({
	url: "/v1/auth/device/token",
	...options,
	headers: {
		"Content-Type": "application/json",
		...options.headers
	}
});
/**
* Cancel a queued or running job
*/
const deleteV1JobsById = (options) => (options.client ?? client).delete({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/jobs/{id}",
	...options
});
/**
* Get a job
*/
const getV1JobsById = (options) => (options.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/jobs/{id}",
	...options
});
/**
* Download the PDF of a job
*/
const getV1JobsByIdPdf = (options) => (options.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/jobs/{id}/pdf",
	...options
});
/**
* Download the full LaTeX log of a job
*/
const getV1JobsByIdLog = (options) => (options.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/jobs/{id}/log",
	...options
});
/**
* List templates
*/
const getV1Templates = (options) => (options?.client ?? client).get({
	url: "/v1/templates",
	...options
});
/**
* Get a template and its file list
*/
const getV1TemplatesById = (options) => (options.client ?? client).get({
	url: "/v1/templates/{id}",
	...options
});
/**
* Read one template file
*/
const getV1TemplatesByIdFilesByPath = (options) => (options.client ?? client).get({
	url: "/v1/templates/{id}/files/{path}",
	...options
});
/**
* Download the template as a zip
*/
const getV1TemplatesByIdArchive = (options) => (options.client ?? client).get({
	url: "/v1/templates/{id}/archive",
	...options
});
/**
* Rendered PDF of the untouched template
*
* Compiles the template on first request and serves the cached PDF afterwards.
*/
const getV1TemplatesByIdPreview = (options) => (options.client ?? client).get({
	url: "/v1/templates/{id}/preview",
	...options
});
/**
* Browse and search the public template gallery
*
* Without `q`, sorted by stars (default) or by date. With `q`, ranked by meaning (multilingual embeddings) plus keyword matches; `sort` can still reorder the matches. Send a token to get `starred` flags and to use `mine` or `starred`.
*/
const getV1Gallery = (options) => (options?.client ?? client).get({
	url: "/v1/gallery",
	...options
});
/**
* Most used gallery tags
*/
const getV1GalleryTags = (options) => (options?.client ?? client).get({
	url: "/v1/gallery/tags",
	...options
});
/**
* Delete your template
*/
const deleteV1GalleryById = (options) => (options.client ?? client).delete({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/gallery/{id}",
	...options
});
/**
* Get a gallery template
*/
const getV1GalleryById = (options) => (options.client ?? client).get({
	url: "/v1/gallery/{id}",
	...options
});
/**
* Edit metadata, or hide / unhide (moderators)
*/
const patchV1GalleryById = (options) => (options.client ?? client).patch({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/gallery/{id}",
	...options,
	headers: {
		"Content-Type": "application/json",
		...options.headers
	}
});
/**
* Remove your star
*/
const deleteV1GalleryByIdStar = (options) => (options.client ?? client).delete({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/gallery/{id}/star",
	...options
});
/**
* Star a template
*/
const putV1GalleryByIdStar = (options) => (options.client ?? client).put({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/gallery/{id}/star",
	...options
});
/**
* Report a template
*
* One report per user. A template is hidden after several reports until a moderator reviews it.
*/
const postV1GalleryByIdReport = (options) => (options.client ?? client).post({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/gallery/{id}/report",
	...options,
	headers: {
		"Content-Type": "application/json",
		...options.headers
	}
});
/**
* Download the template files as a zip
*/
const getV1GalleryByIdArchive = (options) => (options.client ?? client).get({
	url: "/v1/gallery/{id}/archive",
	...options
});
/**
* The compiled PDF of the published version
*/
const getV1GalleryByIdPdf = (options) => (options.client ?? client).get({
	url: "/v1/gallery/{id}/pdf",
	...options
});
/**
* List your links
*/
const getV1Links = (options) => (options?.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/links",
	...options
});
/**
* Delete a link and every version
*/
const deleteV1LinksBySlug = (options) => (options.client ?? client).delete({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/links/{slug}",
	...options
});
/**
* Get one of your links with its versions
*/
const getV1LinksBySlug = (options) => (options.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/links/{slug}",
	...options
});
/**
* Rename a link or change its visibility
*/
const patchV1LinksBySlug = (options) => (options.client ?? client).patch({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/links/{slug}",
	...options,
	headers: {
		"Content-Type": "application/json",
		...options.headers
	}
});
/**
* Your public handle
*
* The first segment of your link URLs. Claimed from your username on first use.
*/
const getV1MeHandle = (options) => (options?.client ?? client).get({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/me/handle",
	...options
});
/**
* Change your public handle
*
* Every link moves to the new handle; URLs with the old handle stop working and the old handle can be claimed by someone else.
*/
const putV1MeHandle = (options) => (options.client ?? client).put({
	security: [{
		scheme: "bearer",
		type: "http"
	}],
	url: "/v1/me/handle",
	...options,
	headers: {
		"Content-Type": "application/json",
		...options.headers
	}
});
/**
* Resolve a link
*
* Public and unlisted links need no credential; private links only answer their owner.
*/
const getV1dByHandleBySlug = (options) => (options.client ?? client).get({
	url: "/v1/d/{handle}/{slug}",
	...options
});
/**
* The PDF of a link
*
* Always the latest successful build unless `v` is given. Answers with an `ETag` per version; versioned URLs are cacheable forever.
*/
const getV1dByHandleBySlugPdf = (options) => (options.client ?? client).get({
	url: "/v1/d/{handle}/{slug}/pdf",
	...options
});
// ../../node_modules/.pnpm/fflate@0.8.3/node_modules/fflate/esm/index.mjs
var require = createRequire("/");
var _a;
var Worker;
var isMarkedAsUntransferable;
var workerAdd = ";var __w=require('worker_threads');__w.parentPort.on('message',function(m){onmessage({data:m})}),postMessage=function(m,t){__w.parentPort.postMessage(m,t)},close=process.exit;self=global";
try {
	_a = require("worker_threads"), Worker = _a.Worker, isMarkedAsUntransferable = _a.isMarkedAsUntransferable;
} catch (e) {}
var wk = Worker ? function(c, _, msg, transfer, cb) {
	var done = false;
	var w = new Worker(c + workerAdd, { eval: true }).on("error", function(e) {
		return cb(e, null);
	}).on("message", function(m) {
		return cb(null, m);
	}).on("exit", function(c) {
		if (c && !done) cb(/* @__PURE__ */ new Error("exited with code " + c), null);
	});
	if (isMarkedAsUntransferable) transfer = transfer.filter(function(t) {
		return !isMarkedAsUntransferable(t);
	});
	w.postMessage(msg, transfer);
	w.terminate = function() {
		done = true;
		return Worker.prototype.terminate.call(w);
	};
	return w;
} : function(_, __, ___, ____, cb) {
	setImmediate(function() {
		return cb(/* @__PURE__ */ new Error("async operations unsupported - update to Node 12+ (or Node 10-11 with the --experimental-worker CLI flag)"), null);
	});
	var NOP = function() {};
	return {
		terminate: NOP,
		postMessage: NOP
	};
};
var u8 = Uint8Array;
var u16 = Uint16Array;
var i32 = Int32Array;
var fleb = new u8([
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	1,
	1,
	1,
	1,
	2,
	2,
	2,
	2,
	3,
	3,
	3,
	3,
	4,
	4,
	4,
	4,
	5,
	5,
	5,
	5,
	0,
	0,
	0,
	0
]);
var fdeb = new u8([
	0,
	0,
	0,
	0,
	1,
	1,
	2,
	2,
	3,
	3,
	4,
	4,
	5,
	5,
	6,
	6,
	7,
	7,
	8,
	8,
	9,
	9,
	10,
	10,
	11,
	11,
	12,
	12,
	13,
	13,
	0,
	0
]);
var clim = new u8([
	16,
	17,
	18,
	0,
	8,
	7,
	9,
	6,
	10,
	5,
	11,
	4,
	12,
	3,
	13,
	2,
	14,
	1,
	15
]);
var freb = function(eb, start) {
	var b = new u16(31);
	for (var i = 0; i < 31; ++i) b[i] = start += 1 << eb[i - 1];
	var r = new i32(b[30]);
	for (var i = 1; i < 30; ++i) for (var j = b[i]; j < b[i + 1]; ++j) r[j] = j - b[i] << 5 | i;
	return {
		b,
		r
	};
};
var _a = freb(fleb, 2);
var fl = _a.b;
var revfl = _a.r;
fl[28] = 258, revfl[258] = 28;
var _b = freb(fdeb, 0);
_b.b;
var revfd = _b.r;
var rev = new u16(32768);
for (var i = 0; i < 32768; ++i) {
	var x = (i & 43690) >> 1 | (i & 21845) << 1;
	x = (x & 52428) >> 2 | (x & 13107) << 2;
	x = (x & 61680) >> 4 | (x & 3855) << 4;
	rev[i] = ((x & 65280) >> 8 | (x & 255) << 8) >> 1;
}
var hMap = (function(cd, mb, r) {
	var s = cd.length;
	var i = 0;
	var l = new u16(mb);
	for (; i < s; ++i) if (cd[i]) ++l[cd[i] - 1];
	var le = new u16(mb);
	for (i = 1; i < mb; ++i) le[i] = le[i - 1] + l[i - 1] << 1;
	var co;
	if (r) {
		co = new u16(1 << mb);
		var rvb = 15 - mb;
		for (i = 0; i < s; ++i) if (cd[i]) {
			var sv = i << 4 | cd[i];
			var r_1 = mb - cd[i];
			var v = le[cd[i] - 1]++ << r_1;
			for (var m = v | (1 << r_1) - 1; v <= m; ++v) co[rev[v] >> rvb] = sv;
		}
	} else {
		co = new u16(s);
		for (i = 0; i < s; ++i) if (cd[i]) co[i] = rev[le[cd[i] - 1]++] >> 15 - cd[i];
	}
	return co;
});
var flt = new u8(288);
for (var i = 0; i < 144; ++i) flt[i] = 8;
for (var i = 144; i < 256; ++i) flt[i] = 9;
for (var i = 256; i < 280; ++i) flt[i] = 7;
for (var i = 280; i < 288; ++i) flt[i] = 8;
var fdt = new u8(32);
for (var i = 0; i < 32; ++i) fdt[i] = 5;
var flm = /*#__PURE__*/ hMap(flt, 9, 0);
var fdm = /*#__PURE__*/ hMap(fdt, 5, 0);
var shft = function(p) {
	return (p + 7) / 8 | 0;
};
var slc = function(v, s, e) {
	if (s == null || s < 0) s = 0;
	if (e == null || e > v.length) e = v.length;
	return new u8(v.subarray(s, e));
};
var ec = [
	"unexpected EOF",
	"invalid block type",
	"invalid length/literal",
	"invalid distance",
	"stream finished",
	"no stream handler",
	,
	"no callback",
	"invalid UTF-8 data",
	"extra field too long",
	"date not in range 1980-2099",
	"filename too long",
	"stream finishing",
	"invalid zip data"
];
var err = function(ind, msg, nt) {
	var e = new Error(msg || ec[ind]);
	e.code = ind;
	if (Error.captureStackTrace) Error.captureStackTrace(e, err);
	if (!nt) throw e;
	return e;
};
var wbits = function(d, p, v) {
	v <<= p & 7;
	var o = p / 8 | 0;
	d[o] |= v;
	d[o + 1] |= v >> 8;
};
var wbits16 = function(d, p, v) {
	v <<= p & 7;
	var o = p / 8 | 0;
	d[o] |= v;
	d[o + 1] |= v >> 8;
	d[o + 2] |= v >> 16;
};
var hTree = function(d, mb) {
	var t = [];
	for (var i = 0; i < d.length; ++i) if (d[i]) t.push({
		s: i,
		f: d[i]
	});
	var s = t.length;
	var t2 = t.slice();
	if (!s) return {
		t: et,
		l: 0
	};
	if (s == 1) {
		var v = new u8(t[0].s + 1);
		v[t[0].s] = 1;
		return {
			t: v,
			l: 1
		};
	}
	t.sort(function(a, b) {
		return a.f - b.f;
	});
	t.push({
		s: -1,
		f: 25001
	});
	var l = t[0], r = t[1], i0 = 0, i1 = 1, i2 = 2;
	t[0] = {
		s: -1,
		f: l.f + r.f,
		l,
		r
	};
	while (i1 != s - 1) {
		l = t[t[i0].f < t[i2].f ? i0++ : i2++];
		r = t[i0 != i1 && t[i0].f < t[i2].f ? i0++ : i2++];
		t[i1++] = {
			s: -1,
			f: l.f + r.f,
			l,
			r
		};
	}
	var maxSym = t2[0].s;
	for (var i = 1; i < s; ++i) if (t2[i].s > maxSym) maxSym = t2[i].s;
	var tr = new u16(maxSym + 1);
	var mbt = ln(t[i1 - 1], tr, 0);
	if (mbt > mb) {
		var i = 0, dt = 0;
		var lft = mbt - mb, cst = 1 << lft;
		t2.sort(function(a, b) {
			return tr[b.s] - tr[a.s] || a.f - b.f;
		});
		for (; i < s; ++i) {
			var i2_1 = t2[i].s;
			if (tr[i2_1] > mb) {
				dt += cst - (1 << mbt - tr[i2_1]);
				tr[i2_1] = mb;
			} else break;
		}
		dt >>= lft;
		while (dt > 0) {
			var i2_2 = t2[i].s;
			if (tr[i2_2] < mb) dt -= 1 << mb - tr[i2_2]++ - 1;
			else ++i;
		}
		for (; i >= 0 && dt; --i) {
			var i2_3 = t2[i].s;
			if (tr[i2_3] == mb) {
				--tr[i2_3];
				++dt;
			}
		}
		mbt = mb;
	}
	return {
		t: new u8(tr),
		l: mbt
	};
};
var ln = function(n, l, d) {
	return n.s == -1 ? Math.max(ln(n.l, l, d + 1), ln(n.r, l, d + 1)) : l[n.s] = d;
};
var lc = function(c) {
	var s = c.length;
	while (s && !c[--s]);
	var cl = new u16(++s);
	var cli = 0, cln = c[0], cls = 1;
	var w = function(v) {
		cl[cli++] = v;
	};
	for (var i = 1; i <= s; ++i) if (c[i] == cln && i != s) ++cls;
	else {
		if (!cln && cls > 2) {
			for (; cls > 138; cls -= 138) w(32754);
			if (cls > 2) {
				w(cls > 10 ? cls - 11 << 5 | 28690 : cls - 3 << 5 | 12305);
				cls = 0;
			}
		} else if (cls > 3) {
			w(cln), --cls;
			for (; cls > 6; cls -= 6) w(8304);
			if (cls > 2) w(cls - 3 << 5 | 8208), cls = 0;
		}
		while (cls--) w(cln);
		cls = 1;
		cln = c[i];
	}
	return {
		c: cl.subarray(0, cli),
		n: s
	};
};
var clen = function(cf, cl) {
	var l = 0;
	for (var i = 0; i < cl.length; ++i) l += cf[i] * cl[i];
	return l;
};
var wfblk = function(out, pos, dat) {
	var s = dat.length;
	var o = shft(pos + 2);
	out[o] = s & 255;
	out[o + 1] = s >> 8;
	out[o + 2] = out[o] ^ 255;
	out[o + 3] = out[o + 1] ^ 255;
	for (var i = 0; i < s; ++i) out[o + i + 4] = dat[i];
	return (o + 4 + s) * 8;
};
var wblk = function(dat, out, final, syms, lf, df, eb, li, bs, bl, p) {
	wbits(out, p++, final);
	++lf[256];
	var _a = hTree(lf, 15), dlt = _a.t, mlb = _a.l;
	var _b = hTree(df, 15), ddt = _b.t, mdb = _b.l;
	var _c = lc(dlt), lclt = _c.c, nlc = _c.n;
	var _d = lc(ddt), lcdt = _d.c, ndc = _d.n;
	var lcfreq = new u16(19);
	for (var i = 0; i < lclt.length; ++i) ++lcfreq[lclt[i] & 31];
	for (var i = 0; i < lcdt.length; ++i) ++lcfreq[lcdt[i] & 31];
	var _e = hTree(lcfreq, 7), lct = _e.t, mlcb = _e.l;
	var nlcc = 19;
	for (; nlcc > 4 && !lct[clim[nlcc - 1]]; --nlcc);
	var flen = bl + 5 << 3;
	var ftlen = clen(lf, flt) + clen(df, fdt) + eb;
	var dtlen = clen(lf, dlt) + clen(df, ddt) + eb + 14 + 3 * nlcc + clen(lcfreq, lct) + 2 * lcfreq[16] + 3 * lcfreq[17] + 7 * lcfreq[18];
	if (bs >= 0 && flen <= ftlen && flen <= dtlen) return wfblk(out, p, dat.subarray(bs, bs + bl));
	var lm, ll, dm, dl;
	wbits(out, p, 1 + (dtlen < ftlen)), p += 2;
	if (dtlen < ftlen) {
		lm = hMap(dlt, mlb, 0), ll = dlt, dm = hMap(ddt, mdb, 0), dl = ddt;
		var llm = hMap(lct, mlcb, 0);
		wbits(out, p, nlc - 257);
		wbits(out, p + 5, ndc - 1);
		wbits(out, p + 10, nlcc - 4);
		p += 14;
		for (var i = 0; i < nlcc; ++i) wbits(out, p + 3 * i, lct[clim[i]]);
		p += 3 * nlcc;
		var lcts = [lclt, lcdt];
		for (var it = 0; it < 2; ++it) {
			var clct = lcts[it];
			for (var i = 0; i < clct.length; ++i) {
				var len = clct[i] & 31;
				wbits(out, p, llm[len]), p += lct[len];
				if (len > 15) wbits(out, p, clct[i] >> 5 & 127), p += clct[i] >> 12;
			}
		}
	} else lm = flm, ll = flt, dm = fdm, dl = fdt;
	for (var i = 0; i < li; ++i) {
		var sym = syms[i];
		if (sym > 255) {
			var len = sym >> 18 & 31;
			wbits16(out, p, lm[len + 257]), p += ll[len + 257];
			if (len > 7) wbits(out, p, sym >> 23 & 31), p += fleb[len];
			var dst = sym & 31;
			wbits16(out, p, dm[dst]), p += dl[dst];
			if (dst > 3) wbits16(out, p, sym >> 5 & 8191), p += fdeb[dst];
		} else wbits16(out, p, lm[sym]), p += ll[sym];
	}
	wbits16(out, p, lm[256]);
	return p + ll[256];
};
var deo = /*#__PURE__*/ new i32([
	65540,
	131080,
	131088,
	131104,
	262176,
	1048704,
	1048832,
	2114560,
	2117632
]);
var et = /*#__PURE__*/ new u8(0);
var dflt = function(dat, lvl, plvl, pre, post, st) {
	var s = st.z || dat.length;
	var o = new u8(pre + s + 5 * (1 + Math.ceil(s / 7e3)) + post);
	var w = o.subarray(pre, o.length - post);
	var lst = st.l;
	var pos = (st.r || 0) & 7;
	if (lvl) {
		if (pos) w[0] = st.r >> 3;
		var opt = deo[lvl - 1];
		var n = opt >> 13, c = opt & 8191;
		var msk_1 = (1 << plvl) - 1;
		var prev = st.p || new u16(32768), head = st.h || new u16(msk_1 + 1);
		var bs1_1 = Math.ceil(plvl / 3), bs2_1 = 2 * bs1_1;
		var hsh = function(i) {
			return (dat[i] ^ dat[i + 1] << bs1_1 ^ dat[i + 2] << bs2_1) & msk_1;
		};
		var syms = new i32(25e3);
		var lf = new u16(288), df = new u16(32);
		var lc_1 = 0, eb = 0, i = st.i || 0, li = 0, wi = st.w || 0, bs = 0;
		for (; i + 2 < s; ++i) {
			var hv = hsh(i);
			var imod = i & 32767, pimod = head[hv];
			prev[imod] = pimod;
			head[hv] = imod;
			if (wi <= i) {
				var rem = s - i;
				if ((lc_1 > 7e3 || li > 24576) && (rem > 423 || !lst)) {
					pos = wblk(dat, w, 0, syms, lf, df, eb, li, bs, i - bs, pos);
					li = lc_1 = eb = 0, bs = i;
					for (var j = 0; j < 286; ++j) lf[j] = 0;
					for (var j = 0; j < 30; ++j) df[j] = 0;
				}
				var l = 2, d = 0, ch_1 = c, dif = imod - pimod & 32767;
				if (rem > 2 && hv == hsh(i - dif)) {
					var maxn = Math.min(n, rem) - 1;
					var maxd = Math.min(32767, i);
					var ml = Math.min(258, rem);
					while (dif <= maxd && --ch_1 && imod != pimod) {
						if (dat[i + l] == dat[i + l - dif]) {
							var nl = 0;
							for (; nl < ml && dat[i + nl] == dat[i + nl - dif]; ++nl);
							if (nl > l) {
								l = nl, d = dif;
								if (nl > maxn) break;
								var mmd = Math.min(dif, nl - 2);
								var md = 0;
								for (var j = 0; j < mmd; ++j) {
									var ti = i - dif + j & 32767;
									var cd = ti - prev[ti] & 32767;
									if (cd > md) md = cd, pimod = ti;
								}
							}
						}
						imod = pimod, pimod = prev[imod];
						dif += imod - pimod & 32767;
					}
				}
				if (d) {
					syms[li++] = 268435456 | revfl[l] << 18 | revfd[d];
					var lin = revfl[l] & 31, din = revfd[d] & 31;
					eb += fleb[lin] + fdeb[din];
					++lf[257 + lin];
					++df[din];
					wi = i + l;
					++lc_1;
				} else {
					syms[li++] = dat[i];
					++lf[dat[i]];
				}
			}
		}
		for (i = Math.max(i, wi); i < s; ++i) {
			syms[li++] = dat[i];
			++lf[dat[i]];
		}
		pos = wblk(dat, w, lst, syms, lf, df, eb, li, bs, i - bs, pos);
		if (!lst) {
			st.r = pos & 7 | w[pos / 8 | 0] << 3;
			pos -= 7;
			st.h = head, st.p = prev, st.i = i, st.w = wi;
		}
	} else {
		for (var i = st.w || 0; i < s + lst; i += 65535) {
			var e = i + 65535;
			if (e >= s) {
				w[pos / 8 | 0] = lst;
				e = s;
			}
			pos = wfblk(w, pos + 1, dat.subarray(i, e));
		}
		st.i = s;
	}
	return slc(o, 0, pre + shft(pos) + post);
};
var crct = /*#__PURE__*/ (function() {
	var t = /* @__PURE__ */ new Int32Array(256);
	for (var i = 0; i < 256; ++i) {
		var c = i, k = 9;
		while (--k) c = (c & 1 && -306674912) ^ c >>> 1;
		t[i] = c;
	}
	return t;
})();
var crc = function() {
	var c = -1;
	return {
		p: function(d) {
			var cr = c;
			for (var i = 0; i < d.length; ++i) cr = crct[cr & 255 ^ d[i]] ^ cr >>> 8;
			c = cr;
		},
		d: function() {
			return ~c;
		}
	};
};
var dopt = function(dat, opt, pre, post, st) {
	if (!st) {
		st = { l: 1 };
		if (opt.dictionary) {
			var dict = opt.dictionary.subarray(-32768);
			var newDat = new u8(dict.length + dat.length);
			newDat.set(dict);
			newDat.set(dat, dict.length);
			dat = newDat;
			st.w = dict.length;
		}
	}
	return dflt(dat, opt.level == null ? 6 : opt.level, opt.mem == null ? st.l ? Math.ceil(Math.max(8, Math.min(13, Math.log(dat.length))) * 1.5) : 20 : 12 + opt.mem, pre, post, st);
};
var mrg = function(a, b) {
	var o = {};
	for (var k in a) o[k] = a[k];
	for (var k in b) o[k] = b[k];
	return o;
};
var wcln = function(fn, fnStr, td) {
	var dt = fn();
	var st = fn.toString();
	var ks = st.slice(st.indexOf("[") + 1, st.lastIndexOf("]")).replace(/\s+/g, "").split(",");
	for (var i = 0; i < dt.length; ++i) {
		var v = dt[i], k = ks[i];
		if (typeof v == "function") {
			fnStr += ";" + k + "=";
			var st_1 = v.toString();
			if (v.prototype) {
				if (st_1.indexOf("[native code]") != -1) {
					var spInd = st_1.indexOf(" ", 8) + 1;
					fnStr += st_1.slice(spInd, st_1.indexOf("(", spInd));
				} else {
					fnStr += st_1;
					for (var t in v.prototype) fnStr += ";" + k + ".prototype." + t + "=" + v.prototype[t].toString();
				}
			} else fnStr += st_1;
		} else td[k] = v;
	}
	return fnStr;
};
var ch = [];
var cbfs = function(v) {
	var tl = [];
	for (var k in v) if (v[k].buffer) tl.push((v[k] = new v[k].constructor(v[k])).buffer);
	return tl;
};
var wrkr = function(fns, init, id, cb) {
	if (!ch[id]) {
		var fnStr = "", td_1 = {}, m = fns.length - 1;
		for (var i = 0; i < m; ++i) fnStr = wcln(fns[i], fnStr, td_1);
		ch[id] = {
			c: wcln(fns[m], fnStr, td_1),
			e: td_1
		};
	}
	var td = mrg({}, ch[id].e);
	return wk(ch[id].c + ";onmessage=function(e){for(var k in e.data)self[k]=e.data[k];onmessage=" + init.toString() + "}", id, td, cbfs(td), cb);
};
var bDflt = function() {
	return [
		u8,
		u16,
		i32,
		fleb,
		fdeb,
		clim,
		revfl,
		revfd,
		flm,
		flt,
		fdm,
		fdt,
		rev,
		deo,
		et,
		hMap,
		wbits,
		wbits16,
		hTree,
		ln,
		lc,
		clen,
		wfblk,
		wblk,
		shft,
		slc,
		dflt,
		dopt,
		deflateSync,
		pbf
	];
};
var pbf = function(msg) {
	return postMessage(msg, [msg.buffer]);
};
var cbify = function(dat, opts, fns, init, id, cb) {
	var w = wrkr(fns, init, id, function(err, dat) {
		w.terminate();
		cb(err, dat);
	});
	w.postMessage([dat, opts], opts.consume ? [dat.buffer] : []);
	return function() {
		w.terminate();
	};
};
var wbytes = function(d, b, v) {
	for (; v; ++b) d[b] = v, v >>>= 8;
};
function deflate(data, opts, cb) {
	if (!cb) cb = opts, opts = {};
	if (typeof cb != "function") err(7);
	return cbify(data, opts, [bDflt], function(ev) {
		return pbf(deflateSync(ev.data[0], ev.data[1]));
	}, 0, cb);
}
/**
* Compresses data with DEFLATE without any wrapper
* @param data The data to compress
* @param opts The compression options
* @returns The deflated version of the data
*/
function deflateSync(data, opts) {
	return dopt(data, opts || {}, 0, 0);
}
var fltn = function(d, p, t, o) {
	for (var k in d) {
		var val = d[k], n = p + k, op = o;
		if (Array.isArray(val)) op = mrg(o, val[1]), val = val[0];
		if (ArrayBuffer.isView(val)) t[n] = [val, op];
		else {
			t[n += "/"] = [new u8(0), op];
			fltn(val, n, t, o);
		}
	}
};
var te = typeof TextEncoder != "undefined" && /*#__PURE__*/ new TextEncoder();
var td = typeof TextDecoder != "undefined" && /*#__PURE__*/ new TextDecoder();
try {
	td.decode(et, { stream: true });
} catch (e) {}
/**
* Converts a string into a Uint8Array for use with compression/decompression methods
* @param str The string to encode
* @param latin1 Whether or not to interpret the data as Latin-1. This should
*               not need to be true unless decoding a binary string.
* @returns The string encoded in UTF-8/Latin-1 binary
*/
function strToU8(str, latin1) {
	if (latin1) {
		var ar_1 = new u8(str.length);
		for (var i = 0; i < str.length; ++i) ar_1[i] = str.charCodeAt(i);
		return ar_1;
	}
	if (te) return te.encode(str);
	var l = str.length;
	var ar = new u8(str.length + (str.length >> 1));
	var ai = 0;
	var w = function(v) {
		ar[ai++] = v;
	};
	for (var i = 0; i < l; ++i) {
		if (ai + 5 > ar.length) {
			var n = new u8(ai + 8 + (l - i << 1));
			n.set(ar);
			ar = n;
		}
		var c = str.charCodeAt(i);
		if (c < 128 || latin1) w(c);
		else if (c < 2048) w(192 | c >> 6), w(128 | c & 63);
		else if (c > 55295 && c < 57344) c = 65536 + (c & 1047552) | str.charCodeAt(++i) & 1023, w(240 | c >> 18), w(128 | c >> 12 & 63), w(128 | c >> 6 & 63), w(128 | c & 63);
		else w(224 | c >> 12), w(128 | c >> 6 & 63), w(128 | c & 63);
	}
	return slc(ar, 0, ai);
}
var exfl = function(ex) {
	var le = 0;
	if (ex) for (var k in ex) {
		var l = ex[k].length;
		if (l > 65535) err(9);
		le += l + 4;
	}
	return le;
};
var wzh = function(d, b, f, fn, u, c, ce, co) {
	var fl = fn.length, ex = f.extra, col = co && co.length;
	var exl = exfl(ex);
	wbytes(d, b, ce != null ? 33639248 : 67324752), b += 4;
	if (ce != null) d[b++] = 20, d[b++] = f.os;
	d[b] = 20, b += 2;
	d[b++] = f.flag << 1 | (c < 0 && 8), d[b++] = u && 8;
	d[b++] = f.compression & 255, d[b++] = f.compression >> 8;
	var dt = new Date(f.mtime == null ? Date.now() : f.mtime), y = dt.getFullYear() - 1980;
	if (y < 0 || y > 119) err(10);
	wbytes(d, b, y << 25 | dt.getMonth() + 1 << 21 | dt.getDate() << 16 | dt.getHours() << 11 | dt.getMinutes() << 5 | dt.getSeconds() >> 1), b += 4;
	if (c != -1) {
		wbytes(d, b, f.crc);
		wbytes(d, b + 4, c < 0 ? -c - 2 : c);
		wbytes(d, b + 8, f.size);
	}
	wbytes(d, b + 12, fl);
	wbytes(d, b + 14, exl), b += 16;
	if (ce != null) {
		wbytes(d, b, col);
		wbytes(d, b + 6, f.attrs);
		wbytes(d, b + 10, ce), b += 14;
	}
	d.set(fn, b);
	b += fl;
	if (exl) for (var k in ex) {
		var exf = ex[k], l = exf.length;
		wbytes(d, b, +k);
		wbytes(d, b + 2, l);
		d.set(exf, b + 4), b += 4 + l;
	}
	if (col) d.set(co, b), b += col;
	return b;
};
var wzf = function(o, b, c, d, e) {
	wbytes(o, b, 101010256);
	wbytes(o, b + 8, c);
	wbytes(o, b + 10, c);
	wbytes(o, b + 12, d);
	wbytes(o, b + 16, e);
};
function zip(data, opts, cb) {
	if (!cb) cb = opts, opts = {};
	if (typeof cb != "function") err(7);
	var r = {};
	fltn(data, "", r, opts);
	var k = Object.keys(r);
	var lft = k.length, o = 0, tot = 0;
	var slft = lft, files = new Array(lft);
	var term = [];
	var tAll = function() {
		for (var i = 0; i < term.length; ++i) term[i]();
	};
	var cbd = function(a, b) {
		mt(function() {
			cb(a, b);
		});
	};
	mt(function() {
		cbd = cb;
	});
	var cbf = function() {
		var out = new u8(tot + 22), oe = o, cdl = tot - o;
		tot = 0;
		for (var i = 0; i < slft; ++i) {
			var f = files[i];
			try {
				var l = f.c.length;
				wzh(out, tot, f, f.f, f.u, l);
				var badd = 30 + f.f.length + exfl(f.extra);
				var loc = tot + badd;
				out.set(f.c, loc);
				wzh(out, o, f, f.f, f.u, l, tot, f.m), o += 16 + badd + (f.m ? f.m.length : 0), tot = loc + l;
			} catch (e) {
				return cbd(e, null);
			}
		}
		wzf(out, o, files.length, cdl, oe);
		cbd(null, out);
	};
	if (!lft) cbf();
	var _loop_1 = function(i) {
		var fn = k[i];
		var _a = r[fn], file = _a[0], p = _a[1];
		var c = crc(), size = file.length;
		c.p(file);
		var f = strToU8(fn), s = f.length;
		var com = p.comment, m = com && strToU8(com), ms = m && m.length;
		var exl = exfl(p.extra);
		var compression = p.level == 0 ? 0 : 8;
		var cbl = function(e, d) {
			if (e) {
				tAll();
				cbd(e, null);
			} else {
				var l = d.length;
				files[i] = mrg(p, {
					size,
					crc: c.d(),
					c: d,
					f,
					m,
					u: s != fn.length || m && com.length != ms,
					compression
				});
				o += 30 + s + exl + l;
				tot += 76 + 2 * (s + exl) + (ms || 0) + l;
				if (!--lft) cbf();
			}
		};
		if (s > 65535) cbl(err(11, 0, 1), null);
		if (!compression) cbl(null, file);
		else if (size < 16e4) try {
			cbl(null, deflateSync(file, p));
		} catch (e) {
			cbl(e, null);
		}
		else term.push(deflate(file, p, cbl));
	};
	for (var i = 0; i < slft; ++i) _loop_1(i);
	return tAll;
}
var mt = typeof queueMicrotask == "function" ? queueMicrotask : typeof setTimeout == "function" ? setTimeout : function(fn) {
	fn();
};
// ../sdk/dist/index.mjs
const textEncoder = new TextEncoder();
new TextDecoder();
function toBase64(bytes) {
	if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
	let binary = "";
	const chunk = 32768;
	for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	return btoa(binary);
}
function encodeText(text) {
	return textEncoder.encode(text);
}
function isBrowser() {
	return typeof window !== "undefined" && typeof document !== "undefined";
}
function envVar(name) {
	try {
		return (globalThis.process?.env)?.[name];
	} catch {
		return;
	}
}
/**
* Thrown for every non-2xx response and for transport failures.
* `status` is 0 when the request never reached the server.
*/
var LatexApiError = class extends Error {
	name = "LatexApiError";
	status;
	/** Machine-readable error code (`unauthorized`, `rate_limited`, `compile_failed`, ...). */
	code;
	/** The parsed `application/problem+json` body, when there was one. */
	problem;
	/** Seconds to wait before retrying (`rate_limited`). */
	retryAfterSeconds;
	constructor(message, init) {
		super(message, init.cause === void 0 ? void 0 : { cause: init.cause });
		this.status = init.status;
		this.code = init.code;
		this.problem = init.problem;
		this.retryAfterSeconds = init.retryAfterSeconds;
	}
	/** True for errors worth retrying as-is (network failures, rate limits, 5xx). */
	get retryable() {
		return this.status === 0 || this.status === 429 || this.status >= 500;
	}
};
/** Thrown when LaTeX itself failed (HTTP 422 `compile_failed`). */
var CompileFailedError = class extends LatexApiError {
	name = "CompileFailedError";
	diagnostics;
	logUrl;
	pdfUrl;
	jobId;
	errors;
	warnings;
	constructor(message, init) {
		super(message, init);
		const p = init.problem;
		this.diagnostics = Array.isArray(p.diagnostics) ? p.diagnostics : [];
		this.logUrl = typeof p.logUrl === "string" ? p.logUrl : void 0;
		this.pdfUrl = typeof p.pdfUrl === "string" ? p.pdfUrl : void 0;
		this.jobId = typeof p.jobId === "string" ? p.jobId : void 0;
		this.errors = typeof p.errors === "number" ? p.errors : this.diagnostics.filter((d) => d.severity === "error").length;
		this.warnings = typeof p.warnings === "number" ? p.warnings : this.diagnostics.filter((d) => d.severity === "warning").length;
	}
};
function isProblem(value) {
	return typeof value === "object" && value !== null && typeof value.code === "string" && typeof value.status === "number";
}
function parseRetryAfter(header) {
	if (!header) return void 0;
	const seconds = Number(header);
	if (Number.isFinite(seconds)) return Math.max(0, seconds);
	const date = Date.parse(header);
	if (Number.isNaN(date)) return void 0;
	return Math.max(0, Math.ceil((date - Date.now()) / 1e3));
}
/**
* Builds the right error for a failed request. `body` is whatever was parsed from the
* response (problem JSON or text), or the thrown value for transport failures.
*/
function errorFromResponse(body, response) {
	if (!response) return new LatexApiError(body instanceof Error ? body.message : "Network request failed", {
		status: 0,
		code: "network_error",
		cause: body
	});
	const status = response.status;
	if (response.ok) return new LatexApiError(`Unexpected ${status} response: ${body instanceof Error ? body.message : "unparseable body"}`, {
		status,
		code: "unexpected_response",
		cause: body
	});
	const retryAfterSeconds = parseRetryAfter(response.headers.get("retry-after"));
	if (isProblem(body)) {
		const message = body.detail ? `${body.title}: ${body.detail}` : body.title || body.code;
		if (body.code === "compile_failed") return new CompileFailedError(message, {
			status,
			code: body.code,
			problem: body,
			retryAfterSeconds
		});
		return new LatexApiError(message, {
			status,
			code: body.code,
			problem: body,
			retryAfterSeconds
		});
	}
	const code = status === 401 ? "unauthorized" : status === 404 ? "not_found" : status === 429 ? "rate_limited" : `http_${status}`;
	const text = typeof body === "string" && body.trim() ? body.trim().slice(0, 200) : response.statusText;
	return new LatexApiError(`HTTP ${status}${text ? `: ${text}` : ""}`, {
		status,
		code,
		retryAfterSeconds,
		cause: body
	});
}
/** Builds a LatexApiError from a raw `fetch` Response that is not ok. */
async function errorFromRawResponse(response) {
	const text = await response.text().catch(() => "");
	let body = text;
	try {
		body = JSON.parse(text);
	} catch {}
	return errorFromResponse(body, response);
}
/**
* Minimal SSE parser over a `fetch` body stream. Works in Node 20+ and browsers,
* no `EventSource` needed. Yields one message per blank-line-terminated frame.
*/
async function* parseSse(stream, signal) {
	const reader = stream.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let event = "";
	let data = [];
	let id;
	let retry;
	const onAbort = () => {
		reader.cancel().catch(() => {});
	};
	signal?.addEventListener("abort", onAbort, { once: true });
	const flush = () => {
		if (data.length === 0) {
			event = "";
			return;
		}
		const message = {
			event: event || "message",
			data: data.join("\n")
		};
		if (id !== void 0) message.id = id;
		if (retry !== void 0) message.retry = retry;
		event = "";
		data = [];
		return message;
	};
	const handleLine = (line) => {
		if (line === "") return flush();
		if (line.startsWith(":")) return void 0;
		const colon = line.indexOf(":");
		const field = colon === -1 ? line : line.slice(0, colon);
		let value = colon === -1 ? "" : line.slice(colon + 1);
		if (value.startsWith(" ")) value = value.slice(1);
		switch (field) {
			case "event":
				event = value;
				break;
			case "data":
				data.push(value);
				break;
			case "id":
				if (!value.includes("\0")) id = value;
				break;
			case "retry": {
				const n = Number(value);
				if (Number.isInteger(n)) retry = n;
				break;
			}
		}
	};
	try {
		while (!signal?.aborted) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let newline = buffer.indexOf("\n");
			while (newline !== -1) {
				let line = buffer.slice(0, newline);
				buffer = buffer.slice(newline + 1);
				if (line.endsWith("\r")) line = line.slice(0, -1);
				const message = handleLine(line);
				if (message) yield message;
				newline = buffer.indexOf("\n");
			}
		}
		buffer += decoder.decode();
		if (buffer) {
			const message = handleLine(buffer.replace(/\r$/, ""));
			if (message) yield message;
		}
		const last = flush();
		if (last) yield last;
	} finally {
		signal?.removeEventListener("abort", onAbort);
		reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}
function encodeFiles(files) {
	return files.map((f) => {
		if (typeof f.content === "string") return {
			path: f.path,
			content: f.content
		};
		return {
			path: f.path,
			content: toBase64(f.content),
			encoding: "base64"
		};
	});
}
function optionsToQuery(input) {
	const query = {};
	if (input.engine) query.engine = input.engine;
	if (input.entrypoint) query.entrypoint = input.entrypoint;
	if (input.options?.timeoutMs !== void 0) query.timeoutMs = String(input.options.timeoutMs);
	if (input.options?.bibliography) query.bibliography = input.options.bibliography;
	if (input.options?.force) query.force = "true";
	return query;
}
function cleanOptions(options) {
	if (!options) return void 0;
	const out = {};
	if (options.timeoutMs !== void 0) out.timeoutMs = options.timeoutMs;
	if (options.bibliography !== void 0) out.bibliography = options.bibliography;
	if (options.webhookUrl !== void 0) out.webhookUrl = options.webhookUrl;
	if (options.force !== void 0) out.force = options.force;
	return Object.keys(out).length > 0 ? out : void 0;
}
/**
* Picks the wire format for a compile input: JSON for `files`, `text/x-tex` for `source`,
* `application/zip` for `zip`. Raw bodies fall back to multipart when `webhookUrl` is set,
* because the server only reads that option from a body.
*/
function prepareCompileBody(input) {
	if ("files" in input) {
		if (!Array.isArray(input.files) || input.files.length === 0) throw new TypeError("CompileInput.files must contain at least one file");
		const json = { files: encodeFiles(input.files) };
		if (input.entrypoint) json.entrypoint = input.entrypoint;
		if (input.engine) json.engine = input.engine;
		const options = cleanOptions(input.options);
		if (options) json.options = options;
		return {
			body: JSON.stringify(json),
			contentType: "application/json",
			query: {}
		};
	}
	const needsMultipart = Boolean(input.options?.webhookUrl);
	if ("zip" in input) {
		if (!(input.zip instanceof Uint8Array) || input.zip.byteLength === 0) throw new TypeError("CompileInput.zip must be a non-empty Uint8Array");
		if (needsMultipart) return multipart({ project: input.zip }, input);
		return {
			body: input.zip,
			contentType: "application/zip",
			query: optionsToQuery(input)
		};
	}
	if ("source" in input) {
		if (typeof input.source !== "string" || input.source.length === 0) throw new TypeError("CompileInput.source must be a non-empty string");
		if (needsMultipart) {
			const name = input.entrypoint ?? "main.tex";
			return multipart({ files: [{
				path: name,
				content: encodeText(input.source)
			}] }, {
				...input,
				entrypoint: name
			});
		}
		return {
			body: input.source,
			contentType: "text/x-tex; charset=utf-8",
			query: optionsToQuery(input)
		};
	}
	throw new TypeError("CompileInput must have `files`, `source` or `zip`");
}
function multipart(parts, input) {
	const form = new FormData();
	if (parts.project) {
		const blob = new Blob([parts.project], { type: "application/zip" });
		form.append("project", blob, "project.zip");
	}
	for (const f of parts.files ?? []) form.append("files", new Blob([f.content]), f.path);
	if (input.entrypoint) form.append("entrypoint", input.entrypoint);
	if (input.engine) form.append("engine", input.engine);
	const options = cleanOptions(input.options);
	if (options) form.append("options", JSON.stringify(options));
	return {
		body: form,
		contentType: void 0,
		query: {}
	};
}
function prepareTemplateBody(input) {
	const json = {};
	if (input?.files?.length) json.files = encodeFiles(input.files);
	if (input?.entrypoint) json.entrypoint = input.entrypoint;
	if (input?.engine) json.engine = input.engine;
	const options = cleanOptions(input?.options);
	if (options) json.options = options;
	return {
		body: JSON.stringify(json),
		contentType: "application/json",
		query: {}
	};
}
const TERMINAL_STATUSES = /* @__PURE__ */ new Set([
	"succeeded",
	"failed",
	"timed_out",
	"cancelled"
]);
function isTerminalStatus(status) {
	return TERMINAL_STATUSES.has(status);
}
/**
* Patterns excluded by `packDirectory` before `.latexapiignore` and explicit `ignore`
* options are applied: VCS metadata and LaTeX build artifacts.
*/
const DEFAULT_IGNORE = [
	".git/",
	".hg/",
	".svn/",
	"node_modules/",
	".latexapiignore",
	".DS_Store",
	"Thumbs.db",
	"*.aux",
	"*.log",
	"*.out",
	"*.toc",
	"*.lof",
	"*.lot",
	"*.bbl",
	"*.blg",
	"*.fls",
	"*.fdb_latexmk",
	"*.synctex.gz",
	"*.synctex(busy)",
	"*.xdv",
	"*.dvi",
	"*.nav",
	"*.snm",
	"*.vrb",
	"*.run.xml",
	"*.bcf",
	"*.idx",
	"*.ilg",
	"*.ind"
];
function globToRegexSource(glob) {
	let out = "";
	for (let i = 0; i < glob.length; i++) {
		const ch = glob[i];
		if (ch === "*") {
			if (glob[i + 1] === "*") {
				if (glob[i + 2] === "/") {
					out += "(?:.*/)?";
					i += 2;
				} else {
					out += ".*";
					i += 1;
				}
			} else out += "[^/]*";
		} else if (ch === "?") out += "[^/]";
		else if (ch === "[") {
			const close = glob.indexOf("]", i + 1);
			if (close === -1) out += "\\[";
			else {
				let cls = glob.slice(i + 1, close);
				if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
				out += `[${cls.replace(/\\/g, "\\\\")}]`;
				i = close;
			}
		} else if ("\\^$.|+(){}".includes(ch)) out += `\\${ch}`;
		else out += ch;
	}
	return out;
}
function compileIgnorePattern(raw) {
	let pattern = raw.replace(/\r$/, "");
	if (!pattern.trim() || pattern.trimStart().startsWith("#")) return void 0;
	pattern = pattern.replace(/(?<!\\)\s+$/, "");
	let negated = false;
	if (pattern.startsWith("!")) {
		negated = true;
		pattern = pattern.slice(1);
	}
	if (pattern.startsWith("\\")) pattern = pattern.slice(1);
	let dirOnly = false;
	if (pattern.endsWith("/")) {
		dirOnly = true;
		pattern = pattern.slice(0, -1);
	}
	let anchored = false;
	if (pattern.startsWith("/")) {
		anchored = true;
		pattern = pattern.slice(1);
	} else if (pattern.includes("/")) anchored = true;
	if (!pattern) return void 0;
	const body = globToRegexSource(pattern);
	const source = anchored ? `^${body}$` : `(?:^|/)${body}$`;
	return {
		regex: new RegExp(source),
		negated,
		dirOnly
	};
}
/**
* Builds a gitignore-like matcher. Later patterns win over earlier ones; `!` re-includes.
* Paths must be relative, POSIX-style (`sections/intro.tex`), without a leading `./`.
*/
function createIgnoreMatcher(patterns) {
	const rules = [];
	for (const raw of patterns) {
		const rule = compileIgnorePattern(raw);
		if (rule) rules.push(rule);
	}
	return (relativePath, isDirectory = false) => {
		const normalized = relativePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
		if (!normalized) return false;
		let ignored = false;
		for (const rule of rules) {
			if (rule.dirOnly && !isDirectory) continue;
			if (rule.regex.test(normalized)) ignored = !rule.negated;
		}
		return ignored;
	};
}
/** Parses the content of a `.latexapiignore` (or `.gitignore`) file into patterns. */
function parseIgnoreFile(content) {
	return content.split(/\r?\n/).map((line) => line.replace(/\s+$/, "")).filter((line) => line && !line.startsWith("#"));
}
const STORED_EXTENSIONS = /* @__PURE__ */ new Set([
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"pdf",
	"zip",
	"gz",
	"woff",
	"woff2",
	"mp4",
	"mp3",
	"otf",
	"ttf"
]);
/**
* Lists the files `packDirectory` would include, honoring the same ignore rules.
* Node only.
*/
async function listDirectoryFiles(dir, options = {}) {
	const fs = await import("node:fs/promises");
	const path = await import("node:path");
	const root = path.resolve(dir);
	if (!(await fs.stat(root).catch(() => void 0))?.isDirectory()) throw new Error(`packDirectory: "${dir}" is not a directory`);
	const patterns = [...options.defaults ?? DEFAULT_IGNORE];
	if (options.gitignore !== false) {
		const content = await fs.readFile(path.join(root, ".gitignore"), "utf8").catch(() => void 0);
		if (content !== void 0) patterns.push(...parseIgnoreFile(content));
	}
	const ignoreFile = options.ignoreFile === void 0 ? ".latexapiignore" : options.ignoreFile;
	if (ignoreFile) {
		const content = await fs.readFile(path.join(root, ignoreFile), "utf8").catch(() => void 0);
		if (content !== void 0) patterns.push(...parseIgnoreFile(content));
	}
	if (options.ignore) patterns.push(...options.ignore);
	const ignored = createIgnoreMatcher(patterns);
	const files = [];
	const walk = async (absolute, relative) => {
		const entries = await fs.readdir(absolute, { withFileTypes: true });
		entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		for (const entry of entries) {
			const rel = relative ? `${relative}/${entry.name}` : entry.name;
			const abs = path.join(absolute, entry.name);
			let isDir = entry.isDirectory();
			let isFile = entry.isFile();
			if (entry.isSymbolicLink()) {
				const target = await fs.stat(abs).catch(() => void 0);
				if (!target) continue;
				isDir = target.isDirectory();
				isFile = target.isFile();
			}
			if (isDir) {
				if (ignored(rel, true)) continue;
				await walk(abs, rel);
			} else if (isFile) {
				if (ignored(rel, false)) continue;
				const info = await fs.stat(abs);
				files.push({
					path: rel,
					size: info.size
				});
			}
		}
	};
	await walk(root, "");
	return files;
}
/**
* Zips a project folder for the `zip` transport. Honors `.latexapiignore` (gitignore-like
* globs) on top of built-in exclusions for VCS folders and LaTeX build artifacts. Node only.
*/
async function packDirectory(dir, options = {}) {
	const fs = await import("node:fs/promises");
	const path = await import("node:path");
	const root = path.resolve(dir);
	const files = await listDirectoryFiles(root, options);
	if (files.length === 0) throw new Error(`packDirectory: no files to pack in "${dir}"`);
	const entries = {};
	for (const file of files) {
		const bytes = new Uint8Array(await fs.readFile(path.join(root, ...file.path.split("/"))));
		options.onFile?.(file.path, bytes.byteLength);
		const ext = file.path.split(".").pop()?.toLowerCase() ?? "";
		entries[file.path] = STORED_EXTENSIONS.has(ext) ? [bytes, { level: 0 }] : bytes;
	}
	return new Promise((resolve, reject) => {
		zip(entries, { level: options.level ?? 6 }, (err, data) => {
			if (err) reject(err);
			else resolve(data);
		});
	});
}
const BEARER = [{
	scheme: "bearer",
	type: "http"
}];
function unwrap(result) {
	if (result.error !== void 0 || !result.response?.ok) throw errorFromResponse(result.error, result.response);
	return {
		data: result.data,
		response: result.response
	};
}
function toBytes(data) {
	if (data instanceof Uint8Array) return data;
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (data === void 0 || data === null || data === "") return /* @__PURE__ */ new Uint8Array();
	throw new LatexApiError("Unexpected non-binary response body", {
		status: 0,
		code: "unexpected_response"
	});
}
function toJobEvent(message) {
	if (message.event === "ping") return {
		type: "ping",
		at: message.data
	};
	if (![
		"queued",
		"running",
		"log",
		"done",
		"error"
	].includes(message.event)) return void 0;
	try {
		return {
			...JSON.parse(message.data),
			type: message.event
		};
	} catch {
		return;
	}
}
function sleep(ms, signal) {
	return new Promise((resolve, reject) => {
		if (signal.aborted) return reject(signal.reason);
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}
/** Operations under `/v1/jobs`. */
var JobsApi = class {
	api;
	constructor(api) {
		this.api = api;
	}
	/** `POST /v1/jobs`: enqueue a compile and return immediately. */
	async create(input, opts = {}) {
		const prepared = prepareCompileBody(input);
		const { data } = await this.api.postPrepared("/v1/jobs", {}, prepared, "json", opts.signal);
		return data.job;
	}
	/** `GET /v1/jobs`: the caller's recent jobs, newest first. */
	async list(opts = {}) {
		const { data } = unwrap(await getV1Jobs({
			client: this.api.client,
			query: opts.limit === void 0 ? void 0 : { limit: opts.limit },
			signal: opts.signal
		}));
		return data.jobs;
	}
	/** `GET /v1/jobs/:id`. */
	async get(id, opts = {}) {
		const { data } = unwrap(await getV1JobsById({
			client: this.api.client,
			path: { id },
			signal: opts.signal
		}));
		return data.job;
	}
	/** `DELETE /v1/jobs/:id`: cancel a queued or running job. */
	async cancel(id, opts = {}) {
		const { data } = unwrap(await deleteV1JobsById({
			client: this.api.client,
			path: { id },
			signal: opts.signal
		}));
		return data.job;
	}
	/** `GET /v1/jobs/:id/pdf`. */
	async pdf(id, opts = {}) {
		const { data } = unwrap(await getV1JobsByIdPdf({
			client: this.api.client,
			path: { id },
			parseAs: "arrayBuffer",
			signal: opts.signal
		}));
		return toBytes(data);
	}
	/** `GET /v1/jobs/:id/log`: the full LaTeX log. */
	async log(id, opts = {}) {
		const { data } = unwrap(await getV1JobsByIdLog({
			client: this.api.client,
			path: { id },
			parseAs: "text",
			signal: opts.signal
		}));
		return typeof data === "string" ? data : "";
	}
	/**
	* `GET /v1/jobs/:id/events` as an async iterable of parsed events. Ends after the
	* terminal `done`/`error` event or when the server closes the stream.
	*/
	async *events(id, opts = {}) {
		const url = `${this.api.baseUrl}/v1/jobs/${encodeURIComponent(id)}/events`;
		const response = await this.api.fetch(url, {
			method: "GET",
			headers: {
				...this.api.authHeaders(),
				accept: "text/event-stream"
			},
			signal: opts.signal
		});
		if (!response.ok) throw await errorFromRawResponse(response);
		const contentType = response.headers.get("content-type") ?? "";
		if (!response.body || !contentType.includes("text/event-stream")) {
			await response.body?.cancel().catch(() => {});
			throw new LatexApiError("Server did not return an event stream", {
				status: response.status,
				code: "sse_unsupported"
			});
		}
		for await (const message of parseSse(response.body, opts.signal)) {
			const event = toJobEvent(message);
			if (!event) continue;
			yield event;
			if (event.type === "done" || event.type === "error") return;
		}
	}
	/**
	* Waits until the job reaches a terminal status. Streams `/events` when possible and
	* falls back to polling `GET /v1/jobs/:id`. Resolves with the final job (check
	* `job.status`); throws `LatexApiError` with code `wait_timeout` or `aborted`.
	*/
	async wait(id, opts = {}) {
		const pollMs = Math.max(50, opts.pollMs ?? 1e3);
		const timeoutMs = opts.timeoutMs ?? 6e5;
		const controller = new AbortController();
		const abortError = () => opts.signal?.aborted ? new LatexApiError("Wait aborted", {
			status: 0,
			code: "aborted",
			cause: opts.signal.reason
		}) : new LatexApiError(`Job ${id} did not finish within ${timeoutMs} ms`, {
			status: 0,
			code: "wait_timeout"
		});
		const onOuterAbort = () => controller.abort(opts.signal?.reason);
		opts.signal?.addEventListener("abort", onOuterAbort, { once: true });
		const timer = setTimeout(() => controller.abort(/* @__PURE__ */ new Error("timeout")), timeoutMs);
		const signal = controller.signal;
		const emit = (event) => opts.onEvent?.(event);
		const terminalEvent = (job) => job.status === "succeeded" ? {
			type: "done",
			jobId: job.id,
			at: job.finishedAt ?? (/* @__PURE__ */ new Date()).toISOString(),
			status: job.status
		} : {
			type: "error",
			jobId: job.id,
			at: job.finishedAt ?? (/* @__PURE__ */ new Date()).toISOString(),
			status: job.status,
			message: job.error?.message ?? ""
		};
		try {
			if (opts.signal?.aborted) throw abortError();
			let job = await this.get(id, { signal });
			if (isTerminalStatus(job.status)) {
				emit(terminalEvent(job));
				return job;
			}
			let streamed = false;
			try {
				for await (const event of this.events(id, { signal })) {
					streamed = true;
					emit(event);
					if (event.type === "done" || event.type === "error") return await this.get(id, { signal });
				}
			} catch (error) {
				if (signal.aborted) throw abortError();
				if (error instanceof LatexApiError && [
					401,
					403,
					404
				].includes(error.status)) throw error;
				if (streamed) {
					job = await this.get(id, { signal });
					if (isTerminalStatus(job.status)) {
						emit(terminalEvent(job));
						return job;
					}
				}
			}
			let lastStatus = job.status;
			for (;;) {
				if (signal.aborted) throw abortError();
				try {
					await sleep(pollMs, signal);
				} catch {
					throw abortError();
				}
				job = await this.get(id, { signal }).catch((error) => {
					if (signal.aborted) throw abortError();
					throw error;
				});
				if (isTerminalStatus(job.status)) {
					emit(terminalEvent(job));
					return job;
				}
				if (job.status !== lastStatus) {
					lastStatus = job.status;
					if (job.status === "queued" || job.status === "running") emit({
						type: job.status,
						jobId: job.id,
						at: job.startedAt ?? (/* @__PURE__ */ new Date()).toISOString()
					});
				}
			}
		} finally {
			clearTimeout(timer);
			opts.signal?.removeEventListener("abort", onOuterAbort);
			if (!signal.aborted) controller.abort();
		}
	}
};
/** Operations under `/v1/templates`. */
var TemplatesApi = class {
	api;
	constructor(api) {
		this.api = api;
	}
	/** `GET /v1/templates`. */
	async list(opts = {}) {
		const { data } = unwrap(await getV1Templates({
			client: this.api.client,
			signal: opts.signal
		}));
		return data.templates;
	}
	/** `GET /v1/templates/:id`. */
	async get(id, opts = {}) {
		const { data } = unwrap(await getV1TemplatesById({
			client: this.api.client,
			path: { id },
			signal: opts.signal
		}));
		return data.template;
	}
	/** `GET /v1/templates/:id/files/:path`: one file of the template. */
	async file(id, path, opts = {}) {
		const { data } = unwrap(await getV1TemplatesByIdFilesByPath({
			client: this.api.client,
			path: {
				id,
				path
			},
			parseAs: "arrayBuffer",
			signal: opts.signal
		}));
		return toBytes(data);
	}
	/** `GET /v1/templates/:id/archive`: the template as a zip (entries prefixed with `<id>/`). */
	async archive(id, opts = {}) {
		const { data } = unwrap(await getV1TemplatesByIdArchive({
			client: this.api.client,
			path: { id },
			parseAs: "arrayBuffer",
			signal: opts.signal
		}));
		return toBytes(data);
	}
	/** `GET /v1/templates/:id/preview`: the rendered PDF of the untouched template. */
	async preview(id, opts = {}) {
		const { data } = unwrap(await getV1TemplatesByIdPreview({
			client: this.api.client,
			path: { id },
			parseAs: "arrayBuffer",
			signal: opts.signal
		}));
		return toBytes(data);
	}
	async compile(id, input, opts = {}) {
		const prepared = prepareTemplateBody(input);
		return this.api.compileWith("/v1/templates/{id}/compile", { id }, prepared, opts);
	}
	/** `POST /v1/templates/:id/jobs`: compile the template asynchronously. */
	async createJob(id, input, opts = {}) {
		const prepared = prepareTemplateBody(input);
		const { data } = await this.api.postPrepared("/v1/templates/{id}/jobs", { id }, prepared, "json", opts.signal);
		return data.job;
	}
};
/**
* The public community gallery under `/v1/gallery`. Browsing is anonymous; publishing,
* starring and reporting need a signed-in user's token.
*/
var GalleryApi = class {
	api;
	constructor(api) {
		this.api = api;
	}
	/** `GET /v1/gallery`: browse (sorted by stars or date) or search with `q` (by meaning). */
	async search(input = {}, opts = {}) {
		const query = {};
		if (input.q) query.q = input.q;
		if (input.tags?.length) query.tags = input.tags.join(",");
		if (input.category) query.category = input.category;
		if (input.sort) query.sort = input.sort;
		if (input.mine) query.mine = "true";
		if (input.starred) query.starred = "true";
		if (input.limit !== void 0) query.limit = input.limit;
		if (input.offset !== void 0) query.offset = input.offset;
		const { data } = unwrap(await getV1Gallery({
			client: this.api.client,
			query,
			security: BEARER,
			signal: opts.signal
		}));
		return data;
	}
	/** `GET /v1/gallery/tags`: most used tags. */
	async tags(limit, opts = {}) {
		const { data } = unwrap(await getV1GalleryTags({
			client: this.api.client,
			query: limit === void 0 ? void 0 : { limit },
			signal: opts.signal
		}));
		return data.tags;
	}
	/** `GET /v1/gallery/:id`. */
	async get(id, opts = {}) {
		const { data } = unwrap(await getV1GalleryById({
			client: this.api.client,
			path: { id },
			security: BEARER,
			signal: opts.signal
		}));
		return data.template;
	}
	/**
	* `POST /v1/gallery` (or `PUT /v1/gallery/:id` with `replaceId`): compiles the project and
	* publishes it under CC-BY 4.0. Throws `CompileFailedError` when LaTeX reports errors.
	*/
	async publish(input, opts = {}) {
		const form = new FormData();
		if ("zip" in input) form.append("project", new Blob([input.zip], { type: "application/zip" }), "project.zip");
		else for (const f of input.files) {
			const bytes = typeof f.content === "string" ? encodeText(f.content) : f.content;
			form.append("files", new Blob([bytes]), f.path);
		}
		if (input.name !== void 0) form.append("name", input.name);
		if (input.description !== void 0) form.append("description", input.description);
		if (input.category !== void 0) form.append("category", input.category);
		if (input.tags !== void 0) form.append("tags", JSON.stringify(input.tags));
		if (input.entrypoint) form.append("entrypoint", input.entrypoint);
		if (input.engine) form.append("engine", input.engine);
		form.append("acceptLicense", input.acceptLicense ? "true" : "false");
		const request = {
			url: opts.replaceId ? "/v1/gallery/{id}" : "/v1/gallery",
			path: opts.replaceId ? { id: opts.replaceId } : {},
			body: form,
			bodySerializer: null,
			headers: {
				Accept: "application/json",
				"Content-Type": null
			},
			security: BEARER,
			signal: opts.signal
		};
		return unwrap(opts.replaceId ? await this.api.client.put(request) : await this.api.client.post(request)).data.template;
	}
	/** `PATCH /v1/gallery/:id`: edit name, description, category or tags (author only). */
	async update(id, input, opts = {}) {
		const { data } = unwrap(await patchV1GalleryById({
			client: this.api.client,
			path: { id },
			body: input,
			signal: opts.signal
		}));
		return data.template;
	}
	/** `DELETE /v1/gallery/:id` (author only). */
	async delete(id, opts = {}) {
		unwrap(await deleteV1GalleryById({
			client: this.api.client,
			path: { id },
			signal: opts.signal
		}));
	}
	/** `PUT` (star) or `DELETE` (unstar) `/v1/gallery/:id/star`. */
	async star(id, starred = true, opts = {}) {
		const options = {
			client: this.api.client,
			path: { id },
			signal: opts.signal
		};
		return unwrap(starred ? await putV1GalleryByIdStar(options) : await deleteV1GalleryByIdStar(options)).data;
	}
	/** `POST /v1/gallery/:id/report`. */
	async report(id, reason, opts = {}) {
		const { data } = unwrap(await postV1GalleryByIdReport({
			client: this.api.client,
			path: { id },
			body: { reason },
			signal: opts.signal
		}));
		return data;
	}
	/** `GET /v1/gallery/:id/archive`: the template files as a zip. */
	async archive(id, opts = {}) {
		const { data } = unwrap(await getV1GalleryByIdArchive({
			client: this.api.client,
			path: { id },
			parseAs: "arrayBuffer",
			signal: opts.signal
		}));
		return toBytes(data);
	}
	/** `GET /v1/gallery/:id/pdf`: the compiled PDF of the published version. */
	async pdf(id, opts = {}) {
		const { data } = unwrap(await getV1GalleryByIdPdf({
			client: this.api.client,
			path: { id },
			parseAs: "arrayBuffer",
			signal: opts.signal
		}));
		return toBytes(data);
	}
};
/**
* Permanent links: `/d/<handle>/<slug>` always shows the latest successful build of a
* project. Building needs a signed-in user's token; reading public and unlisted links does not.
*/
var LinksApi = class {
	api;
	constructor(api) {
		this.api = api;
	}
	/**
	* `POST /v1/links/:slug/builds`: compiles the project and, if it produces a PDF, makes it
	* the link's new version (creating the link on its first build). Throws
	* `CompileFailedError` when LaTeX reports errors; the link then keeps its previous version
	* and the problem carries the `link`.
	*/
	async build(slug, input, opts = {}) {
		const form = new FormData();
		if ("zip" in input) form.append("project", new Blob([input.zip], { type: "application/zip" }), "project.zip");
		else for (const f of input.files) {
			const bytes = typeof f.content === "string" ? encodeText(f.content) : f.content;
			form.append("files", new Blob([bytes]), f.path);
		}
		if (input.entrypoint) form.append("entrypoint", input.entrypoint);
		if (input.engine) form.append("engine", input.engine);
		if (input.title !== void 0) form.append("title", input.title);
		if (input.visibility) form.append("visibility", input.visibility);
		const { timeoutMs, bibliography, force } = input.options ?? {};
		if (timeoutMs !== void 0) form.append("timeoutMs", String(timeoutMs));
		if (bibliography) form.append("bibliography", bibliography);
		if (force) form.append("force", "true");
		const source = input.source ?? {};
		if (source.repo) form.append("repo", source.repo);
		if (source.commit) form.append("commit", source.commit);
		if (source.ref) form.append("ref", source.ref);
		if (source.url) form.append("sourceUrl", source.url);
		return unwrap(await this.api.client.post({
			url: "/v1/links/{slug}/builds",
			path: { slug },
			body: form,
			bodySerializer: null,
			headers: {
				Accept: "application/json",
				"Content-Type": null
			},
			security: BEARER,
			signal: opts.signal
		})).data;
	}
	/** `GET /v1/links`: your handle, links and storage use. */
	async list(opts = {}) {
		return unwrap(await getV1Links({
			client: this.api.client,
			signal: opts.signal
		})).data;
	}
	/** `GET /v1/links/:slug`: one of your links (private ones included) with its versions. */
	async get(slug, opts = {}) {
		const { data } = unwrap(await getV1LinksBySlug({
			client: this.api.client,
			path: { slug },
			signal: opts.signal
		}));
		return data.link;
	}
	/** `PATCH /v1/links/:slug`: rename or change visibility. */
	async update(slug, input, opts = {}) {
		const { data } = unwrap(await patchV1LinksBySlug({
			client: this.api.client,
			path: { slug },
			body: input,
			signal: opts.signal
		}));
		return data.link;
	}
	/** `DELETE /v1/links/:slug`: removes the link and every version. */
	async delete(slug, opts = {}) {
		unwrap(await deleteV1LinksBySlug({
			client: this.api.client,
			path: { slug },
			signal: opts.signal
		}));
	}
	/** `GET /v1/me/handle`: the first segment of your link URLs. */
	async handle(opts = {}) {
		return unwrap(await getV1MeHandle({
			client: this.api.client,
			signal: opts.signal
		})).data.handle;
	}
	/** `PUT /v1/me/handle`. Old `/d/<old handle>/...` URLs stop working. */
	async setHandle(handle, opts = {}) {
		return unwrap(await putV1MeHandle({
			client: this.api.client,
			body: { handle },
			signal: opts.signal
		})).data.handle;
	}
	/** `GET /v1/d/:handle/:slug`: anyone's public or unlisted link (private: owner only). */
	async resolve(handle, slug, opts = {}) {
		const { data } = unwrap(await getV1dByHandleBySlug({
			client: this.api.client,
			path: {
				handle,
				slug
			},
			security: BEARER,
			signal: opts.signal
		}));
		return data.link;
	}
	/** `GET /v1/d/:handle/:slug/pdf`: the current PDF, or a given `version`. */
	async pdf(handle, slug, opts = {}) {
		const { data } = unwrap(await getV1dByHandleBySlugPdf({
			client: this.api.client,
			path: {
				handle,
				slug
			},
			query: opts.version === void 0 ? void 0 : { v: opts.version },
			security: BEARER,
			parseAs: "arrayBuffer",
			signal: opts.signal
		}));
		return toBytes(data);
	}
};
/** Personal API tokens under `/v1/tokens` (secrets are only returned by `create`). */
var TokensApi = class {
	api;
	constructor(api) {
		this.api = api;
	}
	/** `GET /v1/tokens`: the caller's tokens, newest first. */
	async list(opts = {}) {
		const { data } = unwrap(await getV1Tokens({
			client: this.api.client,
			signal: opts.signal
		}));
		return data.tokens;
	}
	/**
	* `POST /v1/tokens`. The secret in `token` is shown once. `expiresInDays: null` (or
	* omitted) creates a token that never expires.
	*/
	async create(input, opts = {}) {
		const body = { name: input.name };
		if (input.expiresInDays !== void 0) body.expiresInDays = input.expiresInDays;
		const { data } = unwrap(await postV1Tokens({
			client: this.api.client,
			body,
			signal: opts.signal
		}));
		return data;
	}
	/** `DELETE /v1/tokens/:id`: revoke a token. Irreversible. */
	async revoke(id, opts = {}) {
		const { data } = unwrap(await deleteV1TokensById({
			client: this.api.client,
			path: { id },
			signal: opts.signal
		}));
		return data.apiToken;
	}
};
/** Device sign-in (RFC 8628 style) under `/v1/auth/device`. These calls send no credential. */
var AuthApi = class {
	api;
	constructor(api) {
		this.api = api;
	}
	/** `POST /v1/auth/device`: start a sign-in and get the code to show to the user. */
	async startDevice(input = {}, opts = {}) {
		const { data } = unwrap(await postV1AuthDevice({
			client: this.api.client,
			body: input,
			signal: opts.signal
		}));
		return data;
	}
	/**
	* `POST /v1/auth/device/token`, once. Resolves `pending` / `slow_down` (with the server's
	* `interval` when it sent one) or `approved` with the token. Throws `LatexApiError` with
	* code `access_denied` or `expired_token` (HTTP 400) and for any other failure.
	*/
	async pollDevice(deviceCode, opts = {}) {
		const result = await postV1AuthDeviceToken({
			client: this.api.client,
			body: { deviceCode },
			signal: opts.signal
		});
		if (result.response?.status === 428 && isProblem(result.error)) {
			const code = result.error.code;
			const interval = typeof result.error.interval === "number" ? result.error.interval : void 0;
			return {
				status: code === "slow_down" ? "slow_down" : "pending",
				interval
			};
		}
		const { data } = unwrap(result);
		return {
			status: "approved",
			...data
		};
	}
};
/**
* Ergonomic client for the LaTeX API.
*
* @example
* const api = new LatexApi({ apiKey: process.env.LATEX_API_KEY });
* const { pdf } = await api.compile({ source: "\\documentclass{article}\\begin{document}Hi\\end{document}" });
*/
var LatexApi = class {
	baseUrl;
	/** The generated low-level client, configured with this instance's base URL, key and fetch. */
	client;
	jobs;
	templates;
	gallery;
	links;
	tokens;
	auth;
	/** @internal */
	fetch;
	apiKey;
	userAgent;
	constructor(opts = {}) {
		this.baseUrl = (opts.baseUrl ?? envVar("LATEX_API_URL") ?? "https://latex-api.crafter.run").replace(/\/+$/, "");
		this.apiKey = opts.apiKey ?? opts.token ?? envVar("LATEX_API_TOKEN") ?? envVar("LATEX_API_KEY") ?? void 0;
		const fetchImpl = opts.fetch ?? globalThis.fetch;
		if (typeof fetchImpl !== "function") throw new TypeError("No fetch implementation available; pass one in `fetch`");
		this.fetch = opts.fetch ? opts.fetch : (input, init) => fetchImpl(input, init);
		this.userAgent = opts.userAgent ?? (isBrowser() ? void 0 : `latex-api-sdk/0.3.0`);
		const headers = {};
		if (this.userAgent) headers["User-Agent"] = this.userAgent;
		this.client = createClient(createConfig({
			baseUrl: this.baseUrl,
			fetch: this.fetch,
			headers,
			auth: () => this.apiKey,
			throwOnError: false
		}));
		this.jobs = new JobsApi(this);
		this.templates = new TemplatesApi(this);
		this.gallery = new GalleryApi(this);
		this.links = new LinksApi(this);
		this.tokens = new TokensApi(this);
		this.auth = new AuthApi(this);
	}
	/** True when an API key is configured. */
	get authenticated() {
		return Boolean(this.apiKey);
	}
	/** @internal Headers for requests made outside the generated client (SSE). */
	authHeaders() {
		const headers = {};
		if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;
		if (this.userAgent) headers["user-agent"] = this.userAgent;
		return headers;
	}
	async compile(input, opts = {}) {
		const prepared = prepareCompileBody(input);
		return this.compileWith("/v1/compile", {}, prepared, opts);
	}
	/** Like `compile`, but writes the PDF to `outPath` (Node only). */
	async compileToFile(input, outPath, opts = {}) {
		const result = await this.compile(input, {
			...opts,
			accept: "pdf"
		});
		const fs = await import("node:fs/promises");
		const path = await import("node:path");
		await fs.mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
		await fs.writeFile(outPath, result.pdf);
		return result;
	}
	/** `GET /v1/limits` (public). */
	async limits(opts = {}) {
		return unwrap(await getV1Limits({
			client: this.client,
			signal: opts.signal
		})).data;
	}
	/** `GET /v1/me`: the identity behind the configured credential (validates a token). */
	async me(opts = {}) {
		return unwrap(await getV1Me({
			client: this.client,
			signal: opts.signal
		})).data;
	}
	/** `GET /v1/stats` (requires a key). */
	async stats(opts = {}) {
		return unwrap(await getV1Stats({
			client: this.client,
			signal: opts.signal
		})).data;
	}
	/** `GET /health` (public). Resolves even when the server reports `degraded` (503). */
	async health(opts = {}) {
		const result = await getHealth({
			client: this.client,
			signal: opts.signal
		});
		if (result.response?.status === 503 && isHealth(result.error)) return result.error;
		return unwrap(result).data;
	}
	/** @internal */
	async compileWith(url, path, prepared, opts) {
		const accept = opts.accept ?? "pdf";
		const { data, response } = await this.postPrepared(url, path, prepared, accept, opts.signal);
		if (accept === "json") return { job: data.job };
		return {
			pdf: toBytes(data),
			jobId: response.headers.get("x-job-id") ?? "",
			cached: response.headers.get("x-compile-cached") === "true",
			warnings: Number(response.headers.get("x-compile-warnings") ?? 0) || 0,
			compileMs: Number(response.headers.get("x-compile-duration-ms") ?? 0) || 0
		};
	}
	/** @internal */
	async postPrepared(url, path, prepared, accept, signal) {
		const headers = {
			Accept: accept === "json" ? "application/json" : "application/pdf, application/json",
			"Content-Type": prepared.contentType ?? null
		};
		return unwrap(await this.client.post({
			url,
			path,
			query: prepared.query,
			body: prepared.body,
			bodySerializer: null,
			headers,
			security: BEARER,
			parseAs: accept === "json" ? "json" : "arrayBuffer",
			signal
		}));
	}
};
function isHealth(value) {
	return typeof value === "object" && value !== null && typeof value.status === "string" && typeof value.checks === "object";
}
// src/main.ts
const ACTION_VERSION = "1.0.0";
const ENGINES = [
	"pdflatex",
	"xelatex",
	"lualatex"
];
const BIBLIOGRAPHY = [
	"auto",
	"bibtex",
	"biber",
	"none"
];
const VISIBILITIES = [
	"public",
	"unlisted",
	"private"
];
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
/** Annotations past this many are summarized; GitHub shows at most 10 per step anyway. */
const MAX_ANNOTATIONS = 20;
var InputError = class extends Error {};
function oneOf(runner, name, allowed) {
	const value = runner.input(name);
	if (!value) return void 0;
	if (!allowed.includes(value)) throw new InputError(`Input "${name}" must be one of ${allowed.join(", ")}, got "${value}"`);
	return value;
}
/** Repository-relative POSIX path of a diagnostic, for annotations on the diff. */
function annotationPath(projectRel, file) {
	if (!file || path.isAbsolute(file) || file.startsWith("/")) return void 0;
	const joined = path.posix.normalize(path.posix.join(projectRel.split(path.sep).join("/"), file));
	return joined.startsWith("..") ? void 0 : joined.replace(/^\.\//, "");
}
function sourceFromEnv(env) {
	if (!env.GITHUB_REPOSITORY || !env.GITHUB_SHA) return void 0;
	const server = env.GITHUB_SERVER_URL ?? "https://github.com";
	return {
		repo: env.GITHUB_REPOSITORY,
		commit: env.GITHUB_SHA,
		ref: env.GITHUB_REF,
		url: env.GITHUB_RUN_ID ? `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}` : `${server}/${env.GITHUB_REPOSITORY}/commit/${env.GITHUB_SHA}`
	};
}
function pdfNameFor(entrypoint) {
	return `${(entrypoint ? path.posix.basename(entrypoint) : "output").replace(/\.(tex|ltx|latex)$/i, "") || "output"}.pdf`;
}
function cell(s) {
	return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}
async function run(runner, env = process.env, makeApi = (options) => new LatexApi(options)) {
	try {
		await runInner(runner, env, makeApi);
	} catch (error) {
		if (error instanceof InputError) return runner.fail(error.message);
		if (error instanceof LatexApiError) {
			const hint = error.status === 401 ? " Check the `token` input: create a token at https://latex-api.crafter.run/dashboard/tokens and store it as a secret." : error.status === 403 ? " Links need a personal token (lta_…), not an operator key." : error.status === 429 ? " Rate limited; retry later." : "";
			return runner.fail(`${error.message}${hint}`);
		}
		runner.fail(error instanceof Error ? error.message : String(error));
	}
}
async function runInner(runner, env, makeApi) {
	const token = runner.input("token");
	if (!token) throw new InputError("The `token` input is empty. Add a personal API token as a secret (e.g. LATEX_API_TOKEN) and pass `token: ${{ secrets.LATEX_API_TOKEN }}`.");
	runner.mask(token);
	const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
	const projectRel = runner.input("path") || ".";
	const projectDir = path.resolve(workspace, projectRel);
	if (!(await promises.stat(projectDir).catch(() => void 0))?.isDirectory()) throw new InputError(`Input "path" is not a directory: ${projectRel}`);
	const entrypoint = runner.input("entrypoint") || void 0;
	const engine = oneOf(runner, "engine", ENGINES);
	const bibliography = oneOf(runner, "bibliography", BIBLIOGRAPHY);
	const visibility = oneOf(runner, "visibility", VISIBILITIES);
	const timeoutRaw = runner.input("timeout");
	const timeoutMs = timeoutRaw ? Number(timeoutRaw) : void 0;
	if (timeoutMs !== void 0 && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) throw new InputError(`Input "timeout" must be a positive number of milliseconds`);
	const slug = runner.input("link") || void 0;
	if (slug && !SLUG.test(slug)) throw new InputError(`Input "link" must be 1-60 characters of a-z, 0-9 and '-', starting and ending with a letter or digit`);
	const title = runner.input("title") || void 0;
	const failOnError = runner.input("fail-on-error").toLowerCase() !== "false";
	const options = {
		timeoutMs,
		bibliography
	};
	const api = makeApi({
		baseUrl: runner.input("api-url") || void 0,
		apiKey: token,
		userAgent: `latex-api-action/${ACTION_VERSION}`
	});
	runner.info(`Packing ${projectRel}`);
	const zip = await packDirectory(projectDir);
	let pdf;
	let jobId;
	let usedEntrypoint = entrypoint;
	let linkInfo;
	try {
		if (slug) {
			runner.info(`Building into link "${slug}" (${zip.byteLength} bytes)`);
			const result = await api.links.build(slug, {
				zip,
				entrypoint,
				engine,
				title,
				visibility,
				source: sourceFromEnv(env),
				options
			});
			jobId = result.job.id;
			usedEntrypoint = result.version.entrypoint;
			pdf = await api.links.pdf(result.link.handle, result.link.slug, { version: result.version.version });
			linkInfo = {
				url: result.link.links.web,
				pdfUrl: result.link.links.pdf,
				version: result.version.version,
				title: result.link.title
			};
		} else {
			runner.info(`Compiling (${zip.byteLength} bytes)`);
			const result = await api.compile({
				zip,
				entrypoint,
				engine,
				options
			}, { accept: "json" });
			if (!("job" in result) || !result.job) throw new Error("Unexpected response from the API");
			const job = result.job;
			if (job.status !== "succeeded") throw new CompileFailedError(job.error?.message ?? "LaTeX reported errors", {
				status: 422,
				code: "compile_failed",
				problem: {
					type: "",
					title: "compile_failed",
					status: 422,
					detail: job.error?.message ?? "LaTeX reported errors",
					code: "compile_failed",
					jobId: job.id,
					diagnostics: job.result?.diagnostics ?? [],
					errors: job.result?.errors ?? 0,
					warnings: job.result?.warnings ?? 0,
					logUrl: job.result?.logUrl
				}
			});
			jobId = job.id;
			usedEntrypoint = job.entrypoint;
			pdf = await api.jobs.pdf(job.id);
		}
	} catch (error) {
		if (!(error instanceof CompileFailedError)) throw error;
		reportFailure(runner, error, projectRel, slug, failOnError);
		return;
	}
	const outputRel = runner.input("output") || path.posix.join(projectRel.split(path.sep).join("/"), pdfNameFor(usedEntrypoint));
	const outputPath = path.resolve(workspace, outputRel);
	await promises.mkdir(path.dirname(outputPath), { recursive: true });
	await promises.writeFile(outputPath, pdf);
	runner.setOutput("pdf", outputRel);
	runner.setOutput("job-id", jobId);
	runner.setOutput("errors", 0);
	if (linkInfo) {
		runner.setOutput("url", linkInfo.url);
		runner.setOutput("pdf-url", linkInfo.pdfUrl);
		runner.setOutput("version", linkInfo.version);
	}
	runner.info(`PDF written to ${outputRel} (${pdf.byteLength} bytes)`);
	if (linkInfo) runner.info(`Published version ${linkInfo.version}: ${linkInfo.url}`);
	const lines = [
		"### ✅ LaTeX compiled",
		"",
		"| | |",
		"|---|---|",
		`| PDF | \`${cell(outputRel)}\` (${Math.round(pdf.byteLength / 1024)} KB) |`
	];
	if (linkInfo) {
		lines.push(`| Link | [${cell(linkInfo.title)}](${linkInfo.url}) · version ${linkInfo.version} |`);
		lines.push(`| Latest PDF | ${linkInfo.pdfUrl} |`);
	}
	lines.push(`| Job | \`${jobId}\` |`, "");
	runner.summary(lines.join("\n"));
}
function reportFailure(runner, error, projectRel, slug, failOnError) {
	const diagnostics = error.diagnostics.filter((d) => d.severity === "error");
	diagnostics.slice(0, MAX_ANNOTATIONS).forEach((d) => {
		const file = annotationPath(projectRel, d.file);
		runner.annotate(failOnError ? "error" : "warning", d.context ? `${d.message}\n${d.context}` : d.message, {
			file,
			line: file ? d.line : void 0,
			title: "LaTeX error"
		});
	});
	const count = error.errors || diagnostics.length;
	if (error.jobId) runner.setOutput("job-id", error.jobId);
	runner.setOutput("errors", count);
	runner.setOutput("pdf", "");
	const link = error.problem?.link;
	const lines = [`### ❌ LaTeX reported ${count} ${count === 1 ? "error" : "errors"}`, ""];
	if (diagnostics.length) {
		lines.push("| File | Line | Message |", "|---|---|---|");
		for (const d of diagnostics.slice(0, 50)) lines.push(`| ${cell(annotationPath(projectRel, d.file) ?? d.file ?? "")} | ${d.line ?? ""} | ${cell(d.message)} |`);
		lines.push("");
	} else lines.push(error.message, "");
	if (slug && link?.links?.web) lines.push(link.currentVersion ? `The link ${link.links.web} still shows version ${link.currentVersion}.` : `The link ${link.links.web} has no successful build yet.`, "");
	if (error.logUrl) lines.push(`Full log (owner only, kept 24 h): ${error.logUrl}`, "");
	runner.summary(lines.join("\n"));
	const message = `LaTeX reported ${count} ${count === 1 ? "error" : "errors"}; see the annotations and the job summary`;
	if (failOnError) runner.fail(message);
	else runner.annotate("warning", `${message} (fail-on-error is false)`);
}
// src/runner.ts
function escapeData(s) {
	return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function escapeProperty(s) {
	return escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
}
/** Appends `name<<delimiter` blocks, the multiline-safe format of GITHUB_OUTPUT. */
function appendKeyValue(file, name, value) {
	const delimiter = `ghadelimiter_${Math.random().toString(36).slice(2)}`;
	appendFileSync(file, `${name}<<${delimiter}${EOL}${value}${EOL}${delimiter}${EOL}`);
}
function githubRunner(env = process.env, write = (line) => process.stdout.write(`${line}${EOL}`)) {
	let failed = false;
	return {
		input(name) {
			return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
		},
		setOutput(name, value) {
			if (env.GITHUB_OUTPUT) appendKeyValue(env.GITHUB_OUTPUT, name, String(value));
			else write(`::set-output name=${name}::${escapeData(String(value))}`);
		},
		mask(secret) {
			if (secret) write(`::add-mask::${escapeData(secret)}`);
		},
		info(message) {
			write(message);
		},
		annotate(level, message, where = {}) {
			const props = Object.entries({
				file: where.file,
				line: where.line,
				title: where.title
			}).filter(([, v]) => v !== void 0 && v !== "").map(([k, v]) => `${k}=${escapeProperty(String(v))}`).join(",");
			write(`::${level}${props ? ` ${props}` : ""}::${escapeData(message)}`);
		},
		summary(markdown) {
			if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}${EOL}`);
		},
		fail(message) {
			if (!failed) write(`::error::${escapeData(message)}`);
			failed = true;
			process.exitCode = 1;
		}
	};
}
// src/index.ts
await run(githubRunner());
export {};
