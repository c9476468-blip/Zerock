/**
 * Zero AI Proxy — Cloudflare Worker (Service Worker format)
 *
 * Receives OpenAI-compatible /chat/completions requests from the Zero app,
 * hides real API keys in environment variables, and rotates between
 * multiple keys automatically when one hits its rate limit.
 *
 * SETUP:
 * 1. Create a new Cloudflare Worker at https://dash.cloudflare.com
 * 2. Paste this entire file as the worker script.
 * 3. Add these environment variables (Settings → Variables):
 *    - GEMINI_KEYS:  comma-separated Gemini API keys
 *    - GROQ_KEYS:    comma-separated Groq API keys (optional)
 * 4. Deploy and copy your Worker URL
 * 5. Paste that URL in settings_service.dart → defaultBridgeProxyUrl
 */

var geminiKeyIndex = 0;
var groqKeyIndex = 0;

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: Object.assign({}, corsHeaders(), { 'Content-Type': 'application/json' }),
  });
}

function getGeminiKeys() {
  try { return typeof GEMINI_KEYS !== 'undefined' ? GEMINI_KEYS : ''; } catch(e) { return ''; }
}

function getGroqKeys() {
  try { return typeof GROQ_KEYS !== 'undefined' ? GROQ_KEYS : ''; } catch(e) { return ''; }
}

function parseKeys(raw) {
  if (!raw) return [];
  return raw.split(',').map(function(k) { return k.trim(); }).filter(function(k) { return k.length > 0; });
}

function pickGemini(model) {
  var keys = parseKeys(getGeminiKeys());
  if (keys.length === 0) return { endpoint: '', apiKey: null, actualModel: model };
  var key = keys[geminiKeyIndex % keys.length];
  geminiKeyIndex++;
  var actualModel = model.startsWith('gemini-') ? model : 'gemini-3.8-flash';
  return {
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    apiKey: key,
    actualModel: actualModel,
  };
}

function pickGroq(model) {
  var keys = parseKeys(getGroqKeys());
  if (keys.length === 0) return { endpoint: '', apiKey: null, actualModel: model };
  var key = keys[groqKeyIndex % keys.length];
  groqKeyIndex++;
  var actualModel = model;
  if (model === 'groq' || model === 'llama' || model === 'groq-llama') {
    actualModel = 'llama-3.3-70b-versatile';
  } else if (model.startsWith('groq-')) {
    actualModel = model.replace('groq-', '');
  }
  return {
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    apiKey: key,
    actualModel: actualModel,
  };
}

async function retryWithNextKey(isGroq, model, body) {
  var keys = parseKeys(isGroq ? getGroqKeys() : getGeminiKeys());
  if (keys.length <= 1) return null;

  for (var attempt = 0; attempt < Math.min(keys.length - 1, 3); attempt++) {
    var picked = isGroq ? pickGroq(model) : pickGemini(model);
    if (!picked.apiKey) return null;

    body.model = picked.actualModel;
    var headers = { 'Content-Type': 'application/json' };
    headers['Authorization'] = 'Bearer ' + picked.apiKey;
    var url = picked.endpoint;

    try {
      var res = await fetch(url, {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body),
      });
      if (res.status !== 429) {
        return new Response(res.body, {
          status: res.status,
          headers: Object.assign({}, corsHeaders(), { 'Content-Type': res.headers.get('Content-Type') || 'application/json' }),
        });
      }
    } catch(e) {
      continue;
    }
  }
  return null;
}

async function handleRequest(request) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  var url = new URL(request.url);
  if (request.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) {
    return jsonResponse({ error: 'Only POST /chat/completions is supported' }, 404);
  }

  var body;
  try {
    body = await request.json();
  } catch(e) {
    return jsonResponse({ error: 'Invalid JSON body' }, 400);
  }

  var model = (body.model || 'gemini-2.5-flash').toLowerCase();
  var isGroq = model.startsWith('llama') || model.startsWith('groq') || model.indexOf('llama') !== -1;

  var picked = isGroq ? pickGroq(model) : pickGemini(model);

  if (!picked.apiKey) {
    return jsonResponse({
      error: 'No API keys configured for ' + (isGroq ? 'Groq' : 'Gemini') + '. Add ' + (isGroq ? 'GROQ_KEYS' : 'GEMINI_KEYS') + ' to your Worker environment variables.'
    }, 500);
  }

  body.model = picked.actualModel;
  var upstreamHeaders = { 'Content-Type': 'application/json' };
  upstreamHeaders['Authorization'] = 'Bearer ' + picked.apiKey;

  var upstreamUrl = picked.endpoint;

  var upstream;
  var maxRetries = 3;
  for (var attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      upstream = await fetch(upstreamUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: JSON.stringify(body),
      });
    } catch(e) {
      if (attempt === maxRetries) {
        return jsonResponse({ error: 'Upstream request failed: ' + e.message }, 502);
      }
      await new Promise(function(r) { setTimeout(r, 1000 * (attempt + 1)); });
      continue;
    }

    if (upstream.status === 429) {
      var retryResult = await retryWithNextKey(isGroq, model, body);
      if (retryResult) return retryResult;
    }

    if (upstream.status === 503 && attempt < maxRetries) {
      await new Promise(function(r) { setTimeout(r, 1500 * (attempt + 1)); });
      continue;
    }

    break;
  }

  if (upstream.status === 503 && !isGroq) {
    var fallbacks = ['gemini-2.5-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-flash'];
    for (var f = 0; f < fallbacks.length; f++) {
      if (fallbacks[f] === body.model) continue;
      body.model = fallbacks[f];
      try {
        var fbRes = await fetch(upstreamUrl, {
          method: 'POST',
          headers: upstreamHeaders,
          body: JSON.stringify(body),
        });
        if (fbRes.status !== 503 && fbRes.status !== 404) {
          return new Response(fbRes.body, {
            status: fbRes.status,
            headers: Object.assign({}, corsHeaders(), {
              'Content-Type': fbRes.headers.get('Content-Type') || 'application/json',
            }),
          });
        }
      } catch(e) { continue; }
    }
  }

  var responseHeaders = Object.assign({}, corsHeaders(), {
    'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
  });

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

addEventListener('fetch', function(event) {
  event.respondWith(handleRequest(event.request));
});
