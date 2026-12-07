const multer = require('multer');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2048 * 1024 },
});

module.exports = { logoUpload: upload.single('logo') };
