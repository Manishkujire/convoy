const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 2e5 });
const okPhoto = (x) => typeof x === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(x) && x.length < 120000 ? x : null;
app.use(express.static(__dirname + '/public'));

// rooms: code -> { members: Map(socketId -> member), alerts: [] }
const rooms = new Map();
const getRoom = (code) => {
  if (!rooms.has(code)) rooms.set(code, { members: new Map(), alerts: [], route: null, host: null });
  return rooms.get(code);
};

io.on('connection', (socket) => {
  let code = null;

  socket.on('join', ({ room, name, color, photo }) => {
    code = String(room || '').toUpperCase().slice(0, 12);
    if (!code) return;
    socket.join(code);
    const r = getRoom(code);
    r.members.set(socket.id, { id: socket.id, name: String(name).slice(0, 20), color, photo: okPhoto(photo), lat: null, lng: null, speed: null, heading: null, ts: Date.now(), status: '' });
    const nm = r.members.get(socket.id).name;
    // creator is host; if host is not currently in the trip, this person takes over
    if (![...r.members.values()].some(x => x.name === r.host)) { r.host = nm; socket.to(code).emit('host', nm); }
    socket.emit('init', { members: [...r.members.values()], alerts: r.alerts.slice(-30), route: r.route, host: r.host });
    socket.to(code).emit('member', r.members.get(socket.id));
  });

  socket.on('pos', (p) => {
    const r = code && rooms.get(code); if (!r) return;
    const m = r.members.get(socket.id); if (!m) return;
    Object.assign(m, { lat: +p.lat, lng: +p.lng, speed: p.speed, heading: p.heading, acc: p.acc, ts: Date.now() });
    if (p.rem) m.rem = p.rem;
    socket.to(code).emit('member', m);
  });

  socket.on('alert', (a) => {
    const r = code && rooms.get(code); if (!r) return;
    const m = r.members.get(socket.id); if (!m) return;
    const alert = { id: Date.now() + Math.random().toString(36).slice(2, 6), from: m.name, color: m.color, type: a.type, text: String(a.text || '').slice(0, 200), lat: a.lat, lng: a.lng, ts: Date.now(), acks: [] };
    if (a.type !== 'chat') m.status = a.type;
    r.alerts.push(alert); if (r.alerts.length > 100) r.alerts.shift();
    io.to(code).emit('alert', alert);
    io.to(code).emit('member', m);
  });

  socket.on('ack', ({ id, reply }) => {
    const r = code && rooms.get(code); if (!r) return;
    const m = r.members.get(socket.id); const a = r.alerts.find(x => x.id === id);
    if (!m || !a) return;
    a.acks = a.acks.filter(x => x.name !== m.name).concat({ name: m.name, reply });
    io.to(code).emit('ack', { id, acks: a.acks });
  });

  socket.on('setRoute', (route) => {
    const r = code && rooms.get(code); const m = r && r.members.get(socket.id);
    if (!m || m.name !== r.host) return;
    r.route = route; // {from:{lat,lng,label}, to:{...}, coords:[[lat,lng]], dist, dur, by}
    r.route.by = m.name;
    io.to(code).emit('route', r.route);
  });

  // mark an alert as done (sender or trip leader) -> removes its icon for everyone
  socket.on('resolve', ({ id }) => {
    const r = code && rooms.get(code); const m = r && r.members.get(socket.id);
    const a = r && r.alerts.find(x => x.id === id); if (!m || !a || a.done) return;
    if (m.name !== a.from && m.name !== r.host) return;
    a.done = m.name;
    for (const x of r.members.values()) if (x.name === a.from && x.status === a.type) { x.status = ''; io.to(code).emit('member', x); }
    io.to(code).emit('resolved', { id, by: m.name });
  });

  socket.on('profile', ({ photo, color }) => {
    const r = code && rooms.get(code); const m = r && r.members.get(socket.id); if (!m) return;
    if (photo !== undefined) m.photo = okPhoto(photo);
    if (color) m.color = String(color).slice(0, 9);
    io.to(code).emit('member', m);
  });

  socket.on('clearStatus', () => {
    const r = code && rooms.get(code); const m = r && r.members.get(socket.id);
    if (m) { m.status = ''; io.to(code).emit('member', m); }
  });

  socket.on('disconnect', () => {
    const r = code && rooms.get(code); if (!r) return;
    const gone = r.members.get(socket.id);
    r.members.delete(socket.id);
    io.to(code).emit('left', socket.id);
    if (gone && gone.name === r.host && r.members.size && ![...r.members.values()].some(x => x.name === r.host)) {
      r.host = r.members.values().next().value.name;
      io.to(code).emit('host', r.host);
    }
    if (r.members.size === 0) setTimeout(() => { const x = rooms.get(code); if (x && x.members.size === 0) rooms.delete(code); }, 30 * 60 * 1000);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log('Convoy running on http://localhost:' + PORT));
