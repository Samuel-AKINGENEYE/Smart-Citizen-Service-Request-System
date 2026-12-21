const sharp = require('sharp');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  secureProcessImage,
  uploadRequestAttachments,
} = require('../server');

const request = require('supertest');
const express = require('express');

describe('Upload image security', () => {
  let testDir;

  beforeEach(() => {
    testDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'scrs-upload-test-')
    );
  });
  describe('Upload middleware security', () => {
  let app;

  beforeEach(() => {
    app = express();

    app.post(
      '/upload',
      uploadRequestAttachments,
      (req, res) => {
        res.status(200).json({
          success: true,
          count: (req.files || []).length,
        });
      }
    );
  });

  test('rejects unsupported file types', async () => {
    const response = await request(app)
      .post('/upload')
      .attach('attachments', Buffer.from('test content'), {
        filename: 'test.txt',
        contentType: 'text/plain',
      });

    expect(response.status).toBe(400);
    expect(response.body.success).toBe(false);
  });
  test('rejects files larger than 10 MB', async () => {
  const uploadsDir = path.join(__dirname, '..', 'uploads');
  const beforeFiles = fs.readdirSync(uploadsDir).sort();

  const response = await request(app)
    .post('/upload')
    .attach('attachments', Buffer.alloc(10 * 1024 * 1024 + 1), {
      filename: 'oversized.jpg',
      contentType: 'image/jpeg',
    });

  expect(response.status).toBe(400);
  expect(response.body.success).toBe(false);
  expect(fs.readdirSync(uploadsDir).sort()).toEqual(beforeFiles);
});

test('rejects more than five attachments', async () => {
  const uploadsDir = path.join(__dirname, '..', 'uploads');
  const beforeFiles = fs.readdirSync(uploadsDir).sort();

  let upload = request(app).post('/upload');

  for (let i = 0; i < 6; i++) {
    upload = upload.attach(
      'attachments',
      Buffer.from('test image'),
      {
        filename: `test-${i}.jpg`,
        contentType: 'image/jpeg',
      }
    );
  }

  const response = await upload;

  expect(response.status).toBe(400);
  expect(response.body.success).toBe(false);
  expect(fs.readdirSync(uploadsDir).sort()).toEqual(beforeFiles);
});

test('rejects combined uploads exceeding 25 MB', async () => {
  const uploadsDir = path.join(__dirname, '..', 'uploads');
  const beforeFiles = fs.readdirSync(uploadsDir).sort();

  let upload = request(app).post('/upload');

  for (let i = 0; i < 3; i++) {
    upload = upload.attach(
      'attachments',
      Buffer.alloc(9 * 1024 * 1024),
      {
        filename: `large-${i}.jpg`,
        contentType: 'image/jpeg',
      }
    );
  }

  const response = await upload;

  expect(response.status).toBe(400);
  expect(response.body.success).toBe(false);
  expect(fs.readdirSync(uploadsDir).sort()).toEqual(beforeFiles);
});
});

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
  });

  test('accepts and re-encodes a valid JPEG', async () => {
    const imagePath = path.join(testDir, 'valid.jpg');

    await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 3,
        background: '#ff0000',
      },
    }).jpeg().toFile(imagePath);

    await expect(secureProcessImage(imagePath, 'image/jpeg')).resolves.toBeUndefined();

    const metadata = await sharp(imagePath).metadata();

    expect(metadata.format).toBe('jpeg');
    expect(metadata.width).toBe(100);
    expect(metadata.height).toBe(100);
    expect(metadata.exif).toBeUndefined();
  });

  test('rejects a fake JPEG containing text', async () => {
    const imagePath = path.join(testDir, 'fake.jpg');

    fs.writeFileSync(imagePath, 'This is not an image');

    await expect(secureProcessImage(imagePath, 'image/jpeg')).rejects.toThrow();
  });
  test('rejects an image with a mismatched MIME type', async () => {
    const imagePath = path.join(testDir, 'spoofed.jpg');

    await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 3,
        background: '#00aa88',
      },
    }).png().toFile(imagePath);

    await expect(
      secureProcessImage(imagePath, 'image/jpeg')
    ).rejects.toThrow('Image MIME type does not match file contents');
  });

  test('cleans up temporary files when image processing fails', async () => {
  const imagePath = path.join(testDir, 'corrupted.jpg');

  fs.writeFileSync(
    imagePath,
    Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02])
  );

  await expect(secureProcessImage(imagePath, 'image/jpeg')).rejects.toThrow();

  expect(fs.existsSync(imagePath)).toBe(true);
  expect(fs.existsSync(`${imagePath}.processed`)).toBe(false);
});

  test('rejects images exceeding 6000 pixels in either dimension', async () => {
    const imagePath = path.join(testDir, 'oversized.jpg');

    await sharp({
      create: {
        width: 6100,
        height: 100,
        channels: 3,
        background: '#ffffff',
      },
    }).jpeg().toFile(imagePath);

    await expect(secureProcessImage(imagePath, 'image/jpeg')).rejects.toThrow(
      'Invalid image dimensions'
    );
  });
    test.each(['png', 'webp'])(
    'accepts and re-encodes a valid %s image',
    async (format) => {
      const imagePath = path.join(testDir, `valid.${format}`);

      const image = sharp({
        create: {
          width: 120,
          height: 80,
          channels: 3,
          background: '#00aa88',
        },
      });

      await image.toFormat(format).toFile(imagePath);

      await expect(
        secureProcessImage(imagePath, `image/${format}`)
      ).resolves.toBeUndefined();

      const metadata = await sharp(imagePath).metadata();

      expect(metadata.format).toBe(format);
      expect(metadata.width).toBe(120);
      expect(metadata.height).toBe(80);
      expect(metadata.exif).toBeUndefined();
    }
  );
});
