const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const apiRoutes = require('./routes');
const { notFound, errorHandler } = require('./middleware/errors');

const app = express();

app.disable('x-powered-by');

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

app.use('/storage', express.static(config.storageDir, { fallthrough: true, maxAge: '1h' }));

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/v1', apiRoutes);

if (config.serveSpa && fs.existsSync(path.join(config.spaDir, 'index.html'))) {
  app.use(express.static(config.spaDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/storage/')) return next();
    return res.sendFile(path.join(config.spaDir, 'index.html'));
  });
}

app.use(notFound);
app.use(errorHandler);

module.exports = app;
