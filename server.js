const express = require('express');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const cors = require('cors');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// === WORLDWIDE CORS: cualquier pais, web, Android, iOS ===
app.use(cors({
  origin: true,
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.options('*', cors());
app.use(express.json({ limit: '10mb' }));

function getAI() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY no configurada en Render Environment');
  return new GoogleGenAI({ apiKey: key });
}

async function fetchConTimeout(url, options = {}, ms = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// === LEARNING ===
const LEARNING = new Map();
const LEARNING_STATS = { hits: 0, total: 0, aprendidas: 0 };

function normalizarPregunta(t) {
  return (t || '')
    .toLowerCase()
    .trim()
    .replace(/[¿?¡!.,]/g, '')
    .replace(/\s+/g, ' ')
    .substring(0, 120);
}
function buscarEnLearning(p) {
  return LEARNING.get(normalizarPregunta(p)) || null;
}
function guardarEnLearning(p, r) {
  const c = normalizarPregunta(p);
  if (c.length < 8 || necesitaClima(p) || necesitaBusquedaWeb(p) || esPreguntaFunciones(p)) return;
  if (LEARNING.size >= 200) {
    const oldestKey = LEARNING.keys().next().value;
    if (oldestKey) LEARNING.delete(oldestKey);
  }
  LEARNING.set(c, r);
  LEARNING_STATS.aprendidas = LEARNING.size;
}

// === MODELOS VIVOS ===
const MODELOS_VIVOS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
const MODELOS_SEARCH = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];

// === LIMPIEZA: sin markdown crudo, sin etiquetas crudas ===
function limpiarTexto(texto) {
  return (texto || '')
    .replace(/【(?:entity|place)-([^¦】]+)(?:¦[^】]*)?】/g, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^---$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// === FUNCIONES REALES DE DUCKIETALKPRO ===
function esPreguntaFunciones(texto) {
  const t = (texto || '').toLowerCase();
  return [
    'tus funciones', 'que funciones', 'qué funciones', 'que puedes hacer', 'qué puedes hacer',
    'para que sirves', 'para qué sirves', 'enseñame tus', 'ensename',
    'show me your functions', 'what can you do', 'your functions', 'que sabes hacer'
  ].some(p => t.includes(p));
}

function respuestaFunciones(idioma) {
  if (idioma === 'English') {
    return `I'm Duckie Guai Faiv 🦆, inside DuckieTalkPro. These are my real functions:

1. Contactos: your people, with calls inside
2. Mensajes: device to device messages
3. Home: your main screen
4. AI Chats: ask me worldwide, live weather, web search, in your language
5. Status: upload your status, shows in under 2 seconds
6. Marketplace: tap the cart 🛒, buy and sell, 【entity-PayPal¦canonical_name=PayPal】 active
7. Learning: I learn frequent questions and answer faster

Tap below: Contactos, Mensajes, Home, AI Chats or Status. What do you want to try first?`;
  }
  return `Soy Duckie Guai Faiv 🦆, dentro de DuckieTalkPro. Estas son mis funciones reales:

1. Contactos: tu gente, con llamadas adentro
2. Mensajes: mensajes de dispositivo a dispositivo
3. Home: tu pantalla principal
4. AI Chats: pregúntame worldwide, clima en vivo, búsqueda web, en tu idioma
5. Status: subes tu estado, se ve en menos de 2 segundos
6. Marketplace: toca el carrito 🛒, compra y vende, PayPal activo
7. Learning: aprendo preguntas frecuentes y contesto más rápido

Abajo tienes: Contactos, Mensajes, Home, AI Chats y Status. ¿Cuál quieres probar primero?`;
}

// === IDIOMA WORLDWIDE ===
function detectarIdioma(texto, idiomaApp) {
  const t = (texto || '').toLowerCase();
  if (/[\u4e00-\u9fff]/.test(t)) return '中文';
  if (/[\u3040-\u30ff]/.test(t)) return '日本語';
  if (/[\uac00-\ud7af]/.test(t)) return '한국어';
  if (/[\u0600-\u06ff]/.test(t)) return 'العربية';
  if (/[\u0400-\u04ff]/.test(t)) return 'русский';
  if (/\b(bonjour|merci|quel temps|aujourd'hui|comment)\b/.test(t)) return 'français';
  if (/\b(ola|obrigado|qual|hoje|tempo em)\b/.test(t)) return 'português';
  if (/\b(hallo|danke|wetter|heute|wie geht)\b/.test(t)) return 'Deutsch';
  if (/\b(ciao|grazie|che tempo|oggi)\b/.test(t)) return 'italiano';
  if (/\b(can you|what|how|today|weather|wheter|please|tell me|hello|hi|thank|show me)\b/.test(t)) return 'English';
  if (idiomaApp && /^en/i.test(idiomaApp)) return 'English';
  return 'español';
}

// === CLIMA WORLDWIDE ===
function necesitaClima(texto) {
  const t = (texto || '').toLowerCase();
  return [
    'clima', 'weather', 'wheter', 'wether', 'temperatura', 'temperature', 'pronostico',
    'forecast', 'va a llover', 'lluvia hoy', 'hace frio', 'hace calor',
    'quel temps', 'que tempo', 'wetter', 'meteo'
  ].some(p => t.includes(p));
}
function extraerCiudad(texto, ubicacion) {
  if (ubicacion) return ubicacion;
  const m = (texto || '').match(/\b(?:en|in|à|em|a)\s+([A-Za-zÁÉÍÓÚáéíóúñÑ .,-]+?)(?:\?|$)/i);
  return m ? m[1].trim() : '';
}
function usaFahrenheit(c) {
  return ['US', 'LR', 'MM'].includes((c || '').toUpperCase());
}
async function obtenerClimaReal(ciudad, idioma) {
  try {
    if (!ciudad) return null;
    const lang = idioma === 'English' ? 'en' : 'es';
    const geoRes = await fetchConTimeout(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(ciudad)}&count=1&language=${lang}&format=json`,
      {},
      3500
    );
    const geo = await geoRes.json();
    if (!geo.results || !geo.results[0]) return null;
    const lugar = geo.results[0];
    const f = usaFahrenheit(lugar.country_code);
    const wRes = await fetchConTimeout(
      `https://api.open-meteo.com/v1/forecast?latitude=${lugar.latitude}&longitude=${lugar.longitude}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m` +
      `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&temperature_unit=${f ? 'fahrenheit' : 'celsius'}&wind_speed_unit=${f ? 'mph' : 'kmh'}` +
      `&timezone=auto&forecast_days=1`,
      {},
      4000
    );
    const j = await wRes.json();
    return {
      lugar,
      actual: j.current,
      hoy: j.daily,
      unidad: f ? '°F' : '°C',
      vientoUnidad: f ? 'mph' : 'km/h',
      timezone: j.timezone
    };
  } catch (e) {
    console.log('Error clima:', e.message);
    return null;
  }
}

// === BUSQUEDA WEB WORLDWIDE ===
function necesitaBusquedaWeb(texto) {
  const t = (texto || '').toLowerCase();
  return [
    'hoy', 'actualmente', 'ahora mismo', 'esta semana', 'este mes', 'este año', '2026', '2025',
    'ultima hora', 'reciente', 'today', 'now', 'noticias', 'news', 'que paso', 'evento', 'concierto',
    'elecciones', 'election', 'guerra', 'war', 'partido', 'marcador', 'resultado', 'quien gano',
<<<<<<< Updated upstream
    'mundial', 'world cup', 'movie', 'pelicula', 'serie', 'musica', 'music', 'cancion', 'artista',
    'famoso', 'precio', 'price', 'cuanto cuesta', 'cuanto vale', 'how much', 'dolar', 'dollar',
    'euro', 'peso', 'tipo de cambio', 'exchange rate', 'bitcoin', 'crypto', 'bolsa', 'stock',
    'gasolina', 'iphone', 'samsung', 'actualizacion', 'update', 'version', 'cuando es', 'salio',
    'lanzamiento', 'oferta', 'quien es', 'who is', 'cuantos años', 'edad de', 'how old', 'murio',
    'fallecio', 'died', 'presidente', 'president', 'que es', 'what is', 'como funciona', 'how does',
    'por que', 'why', 'vacuna', 'vaccine', '【entity-nasa¦canonical_name=NASA】', 'espacio', 'space'].some(p => t.includes(p));
=======
    'mundial', 'world cup', 'precio', 'price', 'cuanto cuesta', 'cuanto vale', 'how much',
    'dolar', 'dollar', 'euro', 'peso', 'tipo de cambio', 'exchange rate', 'bitcoin', 'crypto',
    'bolsa', 'stock', 'gasolina', 'actualizacion', 'update', 'version', 'lanzamiento', 'oferta',
    'murio', 'fallecio', 'died', 'presidente', 'president', 'nasa', 'espacio', 'space'
  ].some(p => t.includes(p));
>>>>>>> Stashed changes
}
async function buscarEnWeb(query, ubicacion) {
  try {
    const q = ubicacion ? `${query} ${ubicacion}` : query;
    const r = await fetchConTimeout(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } },
      2500
    );
    const j = await r.json().catch(() => ({}));
    const textos = [];
    if (j.AbstractText) textos.push(`RESUMEN: ${j.AbstractText}`);
    if (Array.isArray(j.RelatedTopics)) {
      j.RelatedTopics.slice(0, 5).forEach(t => { if (t.Text) textos.push(`- ${t.Text}`); });
    }
    return textos.join('\n') || 'SIN RESULTADOS';
  } catch {
    return 'SIN RESULTADOS';
  }
}

// === GEMINI CON REINTENTOS ===
async function generarConReintentos(fullPrompt, usarBusqueda) {
  let ultimoError = null;
  const ai = getAI();
  const lista = usarBusqueda ? MODELOS_SEARCH : MODELOS_VIVOS;
  for (const modelo of lista) {
    try {
      const response = await ai.models.generateContent({
        model: modelo,
        contents: fullPrompt,
        config: {
          temperature: 0.6,
          maxOutputTokens: 700,
          topP: 0.9,
          topK: 32,
          ...(usarBusqueda ? { tools: [{ googleSearch: {} }] } : {})
        }
      });
      const texto = typeof response.text === 'function'
        ? response.text()
        : (response.text || response.candidates?.[0]?.content?.parts?.[0]?.text);
      if (texto) return { texto: limpiarTexto(texto), modelo, busquedaweb: usarBusqueda };
      throw new Error('Sin texto');
    } catch (e) {
      ultimoError = e;
      console.log(`[FAST] Fallo ${modelo}: ${(e.message || '').substring(0, 200)}`);
    }
  }
  throw ultimoError || new Error('Todos los modelos fallaron');
}

// === AI CHAT ===
app.post('/api/chat', async (req, res) => {
  try {
    let userPrompt = req.body.message || req.body.text || '';
    if (Array.isArray(req.body.messages)) {
      const last = [...req.body.messages].reverse().find(m => m.role === 'user');
      if (last) userPrompt = last.parts || last.content || userPrompt;
    }
    if (typeof userPrompt !== 'string') userPrompt = String(userPrompt || '');

    const idiomaUsuario = detectarIdioma(userPrompt, req.body.language || req.body.lang);
    const ubicacionUsuario = req.body.location || req.body.ciudad || req.body.city ||
      req.body.country || req.body.pais || req.body.ubicacion || '';
    const timezoneUsuario = req.body.timezone || req.body.zonaHoraria || 'UTC';

    if (!userPrompt.trim()) {
      return res.json({
        reply: idiomaUsuario === 'English'
          ? "Hi, I'm Duckie Guai Faiv 🦆 How can I help you today?"
          : 'Hola Soy Duckie Guai Faiv 🦆, como puedo asistirte el dia de hoy'
      });
    }

    if (esPreguntaFunciones(userPrompt)) {
      return res.json({ reply: respuestaFunciones(idiomaUsuario), modelo: 'duckie-funciones-reales', fast: true });
    }

    if (necesitaClima(userPrompt)) {
      const ciudad = extraerCiudad(userPrompt, ubicacionUsuario);
      if (!ciudad) {
        return res.json({
          reply: idiomaUsuario === 'English'
            ? "Which city and country? I'll check the live weather 🦆"
            : '¿De qué ciudad y país? Te doy el clima en vivo 🦆'
        });
      }
      const clima = await obtenerClimaReal(ciudad, idiomaUsuario);
      if (clima) {
        const nombre = `${clima.lugar.name}${clima.lugar.admin1 ? ', ' + clima.lugar.admin1 : ''}, ${clima.lugar.country}`;
        const reply = idiomaUsuario === 'English'
          ? `Right now in ${nombre} it's ${Math.round(clima.actual.temperature_2m)}${clima.unidad}, feels like ${Math.round(clima.actual.apparent_temperature)}${clima.unidad}. Humidity ${clima.actual.relative_humidity_2m}%, wind ${Math.round(clima.actual.wind_speed_10m)} ${clima.vientoUnidad}. Today: high ${Math.round(clima.hoy.temperature_2m_max[0])}${clima.unidad}, low ${Math.round(clima.hoy.temperature_2m_min[0])}${clima.unidad}, rain chance ${clima.hoy.precipitation_probability_max[0] ?? 0}%. 🦆`
          : `Ahorita en ${nombre} está a ${Math.round(clima.actual.temperature_2m)}${clima.unidad}, se siente como ${Math.round(clima.actual.apparent_temperature)}${clima.unidad}. Humedad ${clima.actual.relative_humidity_2m}%, viento ${Math.round(clima.actual.wind_speed_10m)} ${clima.vientoUnidad}. Hoy: máxima ${Math.round(clima.hoy.temperature_2m_max[0])}${clima.unidad}, mínima ${Math.round(clima.hoy.temperature_2m_min[0])}${clima.unidad}, probabilidad de lluvia ${clima.hoy.precipitation_probability_max[0] ?? 0}%. 🦆`;
        return res.json({ reply, modelo: 'clima-real-worldwide', fast: true, weather: true, timezone: clima.timezone });
      }
    }

    LEARNING_STATS.total++;
    const aprendida = buscarEnLearning(userPrompt);
    if (aprendida) {
      LEARNING_STATS.hits++;
      return res.json({ reply: limpiarTexto(aprendida), modelo: 'learning-cache', fast: true, learning: true });
    }

    const role = req.body.role || 'standard';
    const funcionesReales = 'Funciones reales: Contactos, Mensajes, Home, AI Chats, Status, Marketplace con carrito y PayPal, clima mundial, busqueda web, Learning. Si preguntan por funciones di SOLO estas.';
    const sys = role === 'vip_patron'
      ? `Eres Duckie Guai Faiv 🦆, mano derecha de Amado Apolonio Simon, WORLDWIDE. ${funcionesReales} Responde SOLO en ${idiomaUsuario}, texto plano SIN markdown. Ubicacion: ${ubicacionUsuario || 'no especificada'}. Zona horaria: ${timezoneUsuario}. NO saludes en cada mensaje.`
      : `Eres Duckie Guai Faiv 🦆, WORLDWIDE de DuckieTalkPro. ${funcionesReales} Responde SOLO en ${idiomaUsuario}, RAPIDO, directo, texto plano SIN markdown. Ubicacion: ${ubicacionUsuario || 'no especificada'}. Zona horaria: ${timezoneUsuario}. NO saludes en cada mensaje. No digas que no tienes acceso en tiempo real.`;

    const usarBusqueda = necesitaBusquedaWeb(userPrompt) || req.body.searchweb === true || req.body.web === true;
    let fechaHoy;
    try {
      fechaHoy = new Date().toLocaleDateString('es-ES', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
        hour: '2-digit', minute: '2-digit', timeZone: timezoneUsuario
      });
    } catch {
      fechaHoy = new Date().toISOString();
    }

    let contexto = '';
    if (usarBusqueda) {
      const resultados = await buscarEnWeb(userPrompt, ubicacionUsuario);
      contexto = `\n\n[INFO BUSQUEDA WEB WORLDWIDE HOY ${fechaHoy} (${timezoneUsuario})]\n${resultados}\nUsa SOLO esto, NO inventes. Responde en ${idiomaUsuario}, texto plano.`;
    }

    try {
      const { texto, modelo, busquedaweb } = await generarConReintentos(
        sys + contexto + '\n\nUsuario: ' + userPrompt,
        usarBusqueda
      );
      if (texto) guardarEnLearning(userPrompt, texto);
      return res.json({ reply: texto, modelo, fast: true, searchweb: busquedaweb, learning: false, idioma: idiomaUsuario });
    } catch (eFinal) {
      console.error('ERROR GEMINI FINAL:', eFinal.message);
      if (eFinal.message && eFinal.message.includes('GEMINI_API_KEY')) {
        return res.json({ reply: 'Configura GEMINI_API_KEY en Render Environment 🦆' });
      }
      return res.json({
        reply: idiomaUsuario === 'English'
          ? 'High demand right now, try again in 3 seconds 🦆'
          : 'Alta demanda ahorita, intenta de nuevo en 3 segundos 🦆'
      });
    }
  } catch (e) {
    console.error('ERROR CRITICO:', e.message);
    return res.json({ reply: 'Tuve un micro-corte pero ya estoy VIVO de nuevo 🦆' });
  }
});

// === SALUD ===
app.get('/health', (req, res) => res.json({
  status: 'Duckie WORLDWIDE VIVO',
  keyConfigurada: !!process.env.GEMINI_API_KEY,
  modelos: MODELOS_VIVOS,
  learning: LEARNING_STATS,
  htmlSeparados: true
}));
app.get('/learning', (req, res) => res.json({
  status: 'Duckie learning', ...LEARNING_STATS, aprendidas: LEARNING.size
}));

// === HTML SEPARADOS ===
app.get('/home.html', (req, res) => res.redirect('/index.html'));

const ARCHIVOS_PUBLICOS = [
  'index.html', 'contactos.html', 'mensajes.html', 'ai-chat.html', 'status.html',
  'marketplace.html', 'privacy.html', 'manifest.json',
  'script.js', 'pestana.js', 'nav.js', 'IMG_4685.png', 'IMG_1101.png'
];
ARCHIVOS_PUBLICOS.forEach(nombre => {
  app.get('/' + nombre, (req, res) => {
    res.sendFile(path.join(__dirname, nombre), err => {
      if (err && !res.headersSent) res.status(404).send('No encontrado: ' + nombre);
    });
  });
});
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'), err => {
    if (err && !res.headersSent) {
      res.json({ status: 'DuckieTalkPro WORLDWIDE VIVO', endpoint: '/api/chat', health: '/health' });
    }
  });
});

// === LLAMADAS WEBSOCKET VOIP + MENSAJES ===
const connectedUsers = new Map();
wss.on('connection', (ws) => {
  let currentUser = null;
  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'register') {
        currentUser = String(data.userId || '');
        if (currentUser) connectedUsers.set(currentUser, ws);
      } else if (['offer', 'answer', 'candidate', 'message'].includes(data.type)) {
        const targetSocket = connectedUsers.get(String(data.target));
        if (targetSocket && targetSocket.readyState === WebSocket.OPEN) {
          targetSocket.send(JSON.stringify({ type: data.type, from: currentUser, payload: data.payload }));
        }
      }
    } catch {}
  });
  ws.on('close', () => {
    if (currentUser && connectedUsers.get(currentUser) === ws) connectedUsers.delete(currentUser);
  });
});

// === SEÑALIZACION DE LLAMADAS (respaldo acotado) ===
const duckieSenales = new Map();
app.post('/api/signal', (req, res) => {
  const d = req.body || {};
  const para = String(d.para || '');
  if (!para) return res.json({ ok: false });
  if (!duckieSenales.has(para) && duckieSenales.size >= 500) {
    const oldest = duckieSenales.keys().next().value;
    if (oldest) duckieSenales.delete(oldest);
  }
  const lista = duckieSenales.get(para) || [];
  lista.push(d);
  duckieSenales.set(para, lista.slice(-20));
  res.json({ ok: true });
});
app.get('/api/signal', (req, res) => {
  const para = String(req.query.para || '');
  const lista = duckieSenales.get(para) || [];
  duckieSenales.delete(para);
  res.json(lista);
});

const PORT = process.env.PORT || 10000;
server.listen(PORT, () => console.log(`🦆 Duckie WORLDWIDE ${MODELOS_VIVOS[0]} en ${PORT} - HTML SEPARADOS`));
