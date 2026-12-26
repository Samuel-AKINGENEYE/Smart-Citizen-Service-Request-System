// build: 2026-05-17
require('dotenv').config();
const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');
const bcrypt     = require('bcryptjs');
const jwt        = require('jsonwebtoken');
const mysql      = require('mysql2/promise');
const multer     = require('multer');
const path       = require('path');
const fs         = require('fs');
const crypto     = require('crypto');
const nodemailer = require('nodemailer');
const sharp     = require('sharp');

let fileTypeFromFile;

async function getFileType(filePath) {
  if (!fileTypeFromFile) {
    ({ fileTypeFromFile } = await import('file-type'));
  }

  return fileTypeFromFile(filePath);
}

async function secureProcessImage(filePath, expectedMimeType) {
  const detectedType = await getFileType(filePath);

  const allowedFormats = {
    jpg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
  };

  if (
    !detectedType ||
    allowedFormats[detectedType.ext] !== detectedType.mime
  ) {
    throw new Error('Invalid image format');
  }

   if (detectedType.mime !== expectedMimeType) {
    throw new Error('Image MIME type does not match file contents');
  }

  const image = sharp(filePath, {
    failOn: 'error',
    limitInputPixels: 36_000_000,
  });

  const processedPath = `${filePath}.processed`;

  try {
    const metadata = await image.metadata();

    if (
      !metadata.width ||
      !metadata.height ||
      metadata.width > 6000 ||
      metadata.height > 6000
    ) {
      throw new Error('Invalid image dimensions');
    }

    const output = image.rotate();

    if (detectedType.ext === 'jpg') {
      await output.jpeg({ quality: 85 }).toFile(processedPath);
    } else if (detectedType.ext === 'png') {
      await output.png({ compressionLevel: 8 }).toFile(processedPath);
    } else {
      await output.webp({ quality: 85 }).toFile(processedPath);
    }

    await fs.promises.rename(processedPath, filePath);
  } catch (error) {
    await fs.promises.unlink(processedPath).catch(() => {});
    throw error;
  }
}

const app  = express();
app.set('trust proxy', 1);

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
});

app.use(limiter);
app.use(helmet());

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const requiredVariables = [
  'JWT_SECRET',
  'DB_HOST',
  'DB_USER',
  'DB_PASSWORD',
  'DB_NAME'
];

if (IS_PRODUCTION) {
  requiredVariables.push('BASE_URL', 'FRONTEND_URL', 'EMAIL_USER', 'EMAIL_PASS');
}

const missingVariables = requiredVariables.filter(
  (key) => !process.env[key]?.trim()
);

if (missingVariables.length) {
  throw new Error(
    `Missing required environment variables: ${missingVariables.join(', ')}`
  );
}

const JWT_SECRET = process.env.JWT_SECRET;

if (IS_PRODUCTION) {
  if (JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters in production.');
  }

  for (const key of ['BASE_URL', 'FRONTEND_URL']) {
    const urls = key === 'BASE_URL'
      ? [process.env.BASE_URL]
      : process.env.FRONTEND_URL.split(',');

    for (const value of urls) {
      let parsed;

      try {
        parsed = new URL(value.trim());
      } catch {
        throw new Error(`${key} contains an invalid URL.`);
      }

      if (parsed.protocol !== 'https:') {
        throw new Error(`${key} must use HTTPS in production.`);
      }

      if (
        parsed.username ||
        parsed.password ||
        parsed.pathname !== '/' ||
        parsed.search ||
        parsed.hash
      ) {
        throw new Error(`${key} must contain only an origin, without paths or credentials.`);
      }
    }
  }
}

const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

const allowedOrigins = new Set(
  (process.env.FRONTEND_URL ||
    'https://smart-citizen-service-request-syste.vercel.app')
    .split(',')
    .map((origin) => {
      try {
        return new URL(origin.trim()).origin;
      } catch {
        return '';
      }
    })
    .filter(Boolean)
);

if (!IS_PRODUCTION) {
  allowedOrigins.add('http://localhost:3000');
  allowedOrigins.add('http://127.0.0.1:3000');
}

// ========================
// MIDDLEWARE
// ========================
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origin not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Uploads
const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR));

// ========================
// DATABASE
// ========================
const databaseName =
  process.env.NODE_ENV === 'test'
    ? process.env.TEST_DB_NAME
    : process.env.DB_NAME;

if (process.env.NODE_ENV === 'test' && databaseName !== 'smart_city_test') {
  throw new Error('Tests must use the smart_city_test database');
}
const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: databaseName,
  port: Number(process.env.DB_PORT || 3306),
  waitForConnections: true,
  connectionLimit: 10,
  multipleStatements: false,
});

async function q(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

// ========================
// EMAIL
// ========================
const EMAIL_CONFIGURED = Boolean(
  process.env.EMAIL_USER && process.env.EMAIL_PASS
);

const mailer = EMAIL_CONFIGURED
  ? nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
      }
    })
  : null;

async function sendOtpEmail(toEmail, toName, otp) {
  if (!mailer) {
    console.error('[Email] Email service is not configured.');
    return false;
  }
  try {
    await mailer.sendMail({
      from: `"Smart Citizen System" <${process.env.EMAIL_USER}>`,
      to:   toEmail,
      subject: 'Your Smart Citizen Verification Code',
      html: `
        <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;background:#f8fafc;padding:32px;border-radius:12px;">
          <div style="text-align:center;margin-bottom:24px;">
            <div style="background:#4F46E5;width:56px;height:56px;border-radius:14px;margin:0 auto 12px;line-height:56px;font-size:28px;">🏛️</div>
            <h2 style="color:#1e293b;margin:0;">Smart Citizen</h2>
            <p style="color:#64748b;margin:4px 0 0;">Request System</p>
          </div>
          <div style="background:#fff;border-radius:12px;padding:32px;box-shadow:0 1px 3px rgba(0,0,0,.1);">
            <h3 style="color:#1e293b;margin:0 0 8px;">Hi ${toName || 'there'},</h3>
            <p style="color:#475569;margin:0 0 24px;">Here is your 6-digit verification code. It expires in <strong>10 minutes</strong>.</p>
            <div style="text-align:center;margin:24px 0;">
              <div style="display:inline-block;background:#eff6ff;border:2px solid #bfdbfe;border-radius:12px;padding:16px 40px;">
                <span style="font-size:36px;font-weight:700;letter-spacing:10px;color:#4F46E5;font-family:monospace;">${otp}</span>
              </div>
            </div>
            <p style="color:#94a3b8;font-size:13px;">If you didn't create an account, you can safely ignore this email.</p>
          </div>
          <p style="text-align:center;color:#94a3b8;font-size:12px;margin-top:16px;">© 2026 Smart Citizen Request System</p>
        </div>`,
    });
    return true;
  } catch (err) {
    console.error('[Email] OTP send failed:', err.message);
    return false;
  }
}

async function sendPasswordResetEmail(toEmail, toName, otp) {
  if (!mailer) {
    console.error('[Email] Email service is not configured.');
    return false;
  }

  try {
    await mailer.sendMail({
      from: `"Smart Citizen System" <${process.env.EMAIL_USER}>`,
      to: toEmail,
      subject: 'Password Reset Verification Code',
      html: `
        <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;padding:30px;background:#f8fafc;border-radius:12px;">
          <h2 style="color:#4F46E5;">Smart Citizen</h2>
          <h3>Hello ${toName || 'there'},</h3>
          <p>We received a request to reset your password.</p>
          <p>Your password reset verification code is:</p>
          <div style="font-size:32px;font-weight:bold;letter-spacing:8px;text-align:center;padding:20px;color:#4F46E5;">
            ${otp}
          </div>
          <p>This code expires in 10 minutes.</p>
          <p>If you did not request this, you can safely ignore this email.</p>
        </div>
      `
    });

    return true;
  } catch (err) {
    console.error('[Password Reset Email]', err.message);
    return false;
  }
}

async function sendResponseNotification(toEmail, toName, refNumber, responseMsg) {
  if (!mailer) return;
  try {
    await mailer.sendMail({
      from: `"Smart Citizen System" <${process.env.EMAIL_USER}>`,
      to:   toEmail,
      subject: `Official response on your request ${refNumber}`,
      html: `
        <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;background:#f8fafc;padding:32px;border-radius:12px;">
          <h2 style="color:#4F46E5;">Smart Citizen Request System</h2>
          <p>Dear ${toName || 'Citizen'},</p>
          <p>Your request <strong>${refNumber}</strong> has received an official response from our team:</p>
          <div style="background:#fff;border-left:4px solid #4F46E5;padding:16px 20px;border-radius:8px;margin:16px 0;">
            <p style="color:#1e293b;margin:0;">${responseMsg}</p>
          </div>
          <p>Log in to <a href="https://smart-citizen-service-request-syste.vercel.app">Smart Citizen</a> to view full details and rate our response.</p>
          <p style="color:#94a3b8;font-size:12px;">© 2026 Smart Citizen Request System</p>
        </div>`,
    });
  } catch (err) {
    console.error('[Email] Response notification failed:', err.message);
  }
}

// ========================
// FILE UPLOAD
// ========================

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB per file
const MAX_TOTAL_SIZE = 25 * 1024 * 1024; // 25 MB per request
const MAX_FILES = 5;

const MIME_EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),

  filename: (req, file, cb) => {
    const extension = MIME_EXTENSIONS[file.mimetype];

    if (!extension) {
      return cb(new Error('Only JPEG, PNG, and WebP images are allowed'));
    }

    const filename = crypto.randomBytes(16).toString('hex') + extension;
    cb(null, filename);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: MAX_FILES,
  },
  fileFilter: (req, file, cb) => {
    if (!MIME_EXTENSIONS[file.mimetype]) {
      return cb(
        new Error('Only JPEG, PNG, and WebP images are allowed')
      );
    }

    cb(null, true);
  },
});



const uploadRequestAttachments = (req, res, next) => {
  upload.array('attachments', MAX_FILES)(req, res, async (err) => {
    if (err) {
      const uploadedFiles = req.files || [];

      await Promise.all(
        uploadedFiles.map(async (file) => {
          try {
            await fs.promises.unlink(file.path);
          } catch (cleanupError) {
            if (cleanupError.code !== 'ENOENT') {
              console.error('[Upload Cleanup]', cleanupError.message);
            }
          }
        })
      );

      const message =
        err.message === 'Only JPEG, PNG, and WebP images are allowed'
          ? err.message
          : err.code === 'LIMIT_FILE_SIZE'
            ? 'Each attachment must be 10 MB or smaller.'
            : err.code === 'LIMIT_FILE_COUNT'
              ? 'You can upload a maximum of 5 attachments.'
              : 'Invalid attachment. Please check your files.';

      return res.status(400).json({
        success: false,
        message,
      });
    }

    const totalSize = (req.files || []).reduce(
      (total, file) => total + file.size,
      0
    );

    if (totalSize > MAX_TOTAL_SIZE) {
      await Promise.all(
        (req.files || []).map(async (file) => {
          try {
            await fs.promises.unlink(file.path);
          } catch (cleanupError) {
            if (cleanupError.code !== 'ENOENT') {
              console.error('[Upload Cleanup]', cleanupError.message);
            }
          }
        })
      );

      return res.status(400).json({
        success: false,
        message: 'The combined attachment size must not exceed 25 MB.',
      });
    }

    next();
  });
};
// ========================
// AUTH MIDDLEWARE
// ========================


function authenticateToken(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Token required',
    });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({
        success: false,
        message: 'Invalid or expired token',
      });
    }

    req.user = user;
    next();
  });
}

function requireAdmin(req, res, next) {
  if (!['super_admin', 'department_admin'].includes(req.user?.role)) {
    return res.status(403).json({
      success: false,
      message: 'Admin access required',
    });
  }

  next();
}

// ========================
// GAMIFICATION
// ========================

async function awardPoints(userId, pts, reason) {
  try {
    await q(
      'UPDATE users SET points = COALESCE(points,0) + ? WHERE id = ?',
      [pts, userId]
    );

    const [u] = await q(
      'SELECT points FROM users WHERE id = ?',
      [userId]
    );

    if (!u) return;

    const total = u.points || 0;
    let level = 1;
    let badge = 'Newcomer';

    if (total >= 500) {
      level = 5;
      badge = 'City Champion';
    } else if (total >= 200) {
      level = 4;
      badge = 'Community Hero';
    } else if (total >= 100) {
      level = 3;
      badge = 'Active Citizen';
    } else if (total >= 30) {
      level = 2;
      badge = 'Engaged Citizen';
    }

    await q(
      'UPDATE users SET level = ?, badge = ? WHERE id = ?',
      [level, badge, userId]
    );

    console.log(
      `[XP] +${pts} → user ${userId} (${reason}): total ${total} pts, ${badge} Lv${level}`
    );
  } catch (err) {
    console.error('[XP] Error:', err.message);
  }
}

// ========================
// HEALTH
// ========================
app.get('/health', (req, res) => res.json({ status: 'OK', timestamp: new Date() }));

// ========================
// AUTH ROUTES
// ========================

const OTP_EXPIRY_MINUTES = 10;
const OTP_RESEND_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;

function generateOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

// Register using email
app.post('/api/auth/register', async (req, res) => {
  try {
    const { method, email, phone, password, full_name, national_id } = req.body;

    const registrationMethod = method || (email ? 'email' : 'phone');
    const nameClean = String(full_name || '').trim();

    if (!nameClean || !password || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Name and password (minimum 6 characters) are required'
      });
    }

    if (!['email', 'phone'].includes(registrationMethod)) {
      return res.status(400).json({
        success: false,
        message: 'Choose email or phone registration'
      });
    }

    // Email registration
    if (registrationMethod === 'email') {
      const emailClean = String(email || '').trim().toLowerCase();

      if (!emailClean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailClean)) {
        return res.status(400).json({
          success: false,
          message: 'A valid email address is required'
        });
      }

      const [existing] = await q(
        'SELECT id FROM users WHERE email = ?',
        [emailClean]
      );

      if (existing) {
        return res.status(409).json({
          success: false,
          message: 'Email already registered'
        });
      }

      const hash = await bcrypt.hash(password, 12);
      const otp = generateOtp();

      const result = await q(
        `INSERT INTO users
        (email, phone, password_hash, full_name, national_id,
         otp_code, otp_expires_at, otp_attempts, otp_last_sent_at,
         points, level, badge)
         VALUES (?, NULL, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE),
         0, NOW(), 0, 1, 'Newcomer')`,
        [
          emailClean,
          hash,
          nameClean,
          national_id ? String(national_id).trim() : 'N/A',
          otp
        ]
      );

      const sent = await sendOtpEmail(emailClean, nameClean, otp);

      if (!sent) {
        await q('DELETE FROM users WHERE id = ?', [result.insertId]);

        return res.status(503).json({
          success: false,
          message: 'Unable to send verification email. Please try again.'
        });
      }

      return res.status(201).json({
        success: true,
        method: 'email',
        message: 'Verification code sent to your email.',
        userId: result.insertId
      });
    }

    // Phone registration: do not create an unverified account
    // until a real SMS provider has been configured.
    if (registrationMethod === 'phone') {
      const phoneClean = String(phone || '').replace(/\s+/g, '');

      if (!/^\+[1-9]\d{7,14}$/.test(phoneClean)) {
        return res.status(400).json({
          success: false,
          message: 'Enter a valid phone number with country code, e.g. +919876543210'
        });
      }

      return res.status(501).json({
        success: false,
        message: 'Phone registration is not enabled yet. SMS provider integration is required.'
      });
    }

  } catch (err) {
    console.error('[Register]', err.message);
    res.status(500).json({
      success: false,
      message: 'Registration failed'
    });
  }
});

// Verify email OTP
app.post('/api/auth/verify-otp', async (req, res) => {
  try {
    const emailClean = String(req.body.email || '').trim().toLowerCase();
    const otp = String(req.body.otp || '').trim();

    if (!emailClean || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({
        success: false,
        message: 'Valid email and six-digit OTP are required'
      });
    }

    const [u] = await q(
      `SELECT id, otp_code, otp_expires_at, otp_attempts, is_verified
       FROM users WHERE email = ?`,
      [emailClean]
    );

    if (!u) {
      return res.status(404).json({
        success: false,
        message: 'Account not found'
      });
    }

    if (u.is_verified) {
      return res.json({
        success: true,
        message: 'Account is already verified'
      });
    }

    if (!u.otp_code || !u.otp_expires_at ||
        new Date() > new Date(u.otp_expires_at)) {
      return res.status(400).json({
        success: false,
        message: 'OTP expired. Request a new code.'
      });
    }

    if ((u.otp_attempts || 0) >= OTP_MAX_ATTEMPTS) {
      return res.status(429).json({
        success: false,
        message: 'Too many incorrect attempts. Request a new code.'
      });
    }

    if (u.otp_code !== otp) {
      await q(
        'UPDATE users SET otp_attempts = otp_attempts + 1 WHERE id = ?',
        [u.id]
      );

      return res.status(400).json({
        success: false,
        message: 'Incorrect verification code'
      });
    }

    await q(
      `UPDATE users
       SET is_verified = 1,
           otp_code = NULL,
           otp_expires_at = NULL,
           otp_attempts = 0
       WHERE id = ?`,
      [u.id]
    );

    await awardPoints(u.id, 5, 'Account verified');

    return res.json({
      success: true,
      message: 'Account verified! You can now sign in.'
    });

  } catch (err) {
    console.error('[Verify OTP]', err.message);
    res.status(500).json({
      success: false,
      message: 'Verification failed'
    });
  }
});

// Resend email OTP
app.post('/api/auth/resend-otp', async (req, res) => {
  try {
    const emailClean = String(req.body.email || '').trim().toLowerCase();

    if (!emailClean) {
      return res.status(400).json({
        success: false,
        message: 'Email is required'
      });
    }

    const [u] = await q(
      `SELECT id, full_name, is_verified, otp_last_sent_at
       FROM users WHERE email = ?`,
      [emailClean]
    );

    if (!u) {
      return res.status(404).json({
        success: false,
        message: 'Account not found'
      });
    }

    if (u.is_verified) {
      return res.status(400).json({
        success: false,
        message: 'Account is already verified'
      });
    }

    if (u.otp_last_sent_at) {
      const elapsed = (Date.now() - new Date(u.otp_last_sent_at).getTime()) / 1000;

      if (elapsed < OTP_RESEND_SECONDS) {
        return res.status(429).json({
          success: false,
          message: `Please wait ${Math.ceil(OTP_RESEND_SECONDS - elapsed)} seconds before requesting another code.`
        });
      }
    }

    const otp = generateOtp();

    await q(
      `UPDATE users
       SET otp_code = ?,
           otp_expires_at = DATE_ADD(NOW(), INTERVAL 10 MINUTE),
           otp_attempts = 0,
           otp_last_sent_at = NOW()
       WHERE id = ?`,
      [otp, u.id]
    );

    const sent = await sendOtpEmail(emailClean, u.full_name, otp);

    if (!sent) {
      await q(
        `UPDATE users
         SET otp_code = NULL,
             otp_expires_at = NULL,
             otp_attempts = 0,
             otp_last_sent_at = NULL
         WHERE id = ?`,
        [u.id]
      );

      return res.status(503).json({
        success: false,
        message: 'Unable to send email. Please try again later.'
      });
    }

    return res.json({
      success: true,
      message: 'A new verification code has been sent.'
    });

  } catch (err) {
    console.error('[Resend OTP]', err.message);
    res.status(500).json({
      success: false,
      message: 'Unable to resend verification code'
    });
  }
});

/* ============================================================
   PASSWORD RESET
   ============================================================ */

// 1. Request password-reset OTP
app.post('/api/auth/forgot-password', async (req, res) => {
  const genericResponse = {
    success: true,
    message: 'If an account exists for that email, a reset code will be sent.'
  };

  try {
    const email = String(req.body.email || '').trim().toLowerCase();

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        success: false,
        message: 'Enter a valid email address.'
      });
    }

    const [user] = await q(
      `SELECT id, email, full_name, is_verified, is_active,
              reset_last_sent_at
       FROM users WHERE email = ?`,
      [email]
    );

    // Keep the response identical for unknown accounts.
    if (!user || !user.is_verified || !user.is_active) {
      return res.json(genericResponse);
    }

    if (user.reset_last_sent_at) {
      const elapsed =
        (Date.now() - new Date(user.reset_last_sent_at).getTime()) / 1000;

      if (elapsed < OTP_RESEND_SECONDS) {
        return res.json(genericResponse);
      }
    }

    const otp = generateOtp();
    const otpHash = crypto.createHash('sha256').update(otp).digest('hex');

    await q(
      `UPDATE users
       SET reset_token = ?,
           reset_expires_at = DATE_ADD(NOW(), INTERVAL 10 MINUTE),
           reset_attempts = 0,
           reset_last_sent_at = NOW()
       WHERE id = ?`,
      [otpHash, user.id]
    );

    const sent = await sendPasswordResetEmail(
      email,
      user.full_name,
      otp
    );

    if (!sent) {
      await q(
        `UPDATE users
         SET reset_token = NULL, reset_expires_at = NULL
         WHERE id = ?`,
        [user.id]
      );
    }

    return res.json(genericResponse);

  } catch (err) {
    console.error('[Forgot Password]', err.message);
    return res.json(genericResponse);
  }
});


// 2. Verify password-reset OTP
app.post('/api/auth/verify-reset-otp', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const otp = String(req.body.otp || '').trim();

    if (!email || !/^\d{6}$/.test(otp)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid email or verification code.'
      });
    }

    const [user] = await q(
      `SELECT id, reset_token, reset_expires_at, reset_attempts
       FROM users WHERE email = ?`,
      [email]
    );

    if (!user || !user.reset_token || !user.reset_expires_at ||
        new Date(user.reset_expires_at).getTime() <= Date.now()) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code.'
      });
    }

    if (user.reset_attempts >= OTP_MAX_ATTEMPTS) {
      return res.status(429).json({
        success: false,
        message: 'Too many attempts. Request a new reset code.'
      });
    }

    const suppliedHash = crypto.createHash('sha256').update(otp).digest('hex');

    if (suppliedHash !== user.reset_token) {
      await q(
        'UPDATE users SET reset_attempts = reset_attempts + 1 WHERE id = ?',
        [user.id]
      );

      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification code.'
      });
    }

    // Replace the OTP hash with a fresh, single-use reset token hash.
    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenHash = crypto.createHash('sha256')
      .update(resetToken)
      .digest('hex');

    await q(
      `UPDATE users
       SET reset_token = ?,
           reset_expires_at = DATE_ADD(NOW(), INTERVAL 10 MINUTE),
           reset_attempts = 0
       WHERE id = ?`,
      [resetTokenHash, user.id]
    );

    return res.json({
      success: true,
      message: 'Verification successful.',
      resetToken
    });

  } catch (err) {
    console.error('[Verify Reset OTP]', err.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to verify reset code.'
    });
  }
});


// 3. Set a new password
app.post('/api/auth/reset-password', async (req, res) => {
  try {
    const resetToken = String(req.body.resetToken || '');
    const newPassword = String(req.body.newPassword || '');

    if (!resetToken || newPassword.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'A valid reset token and password of at least 8 characters are required.'
      });
    }

    const tokenHash = crypto.createHash('sha256')
      .update(resetToken)
      .digest('hex');

    const [user] = await q(
      `SELECT id FROM users
       WHERE reset_token = ?
       AND reset_expires_at > NOW()`,
      [tokenHash]
    );

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Reset session is invalid or expired. Start again.'
      });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);

    await q(
      `UPDATE users
       SET password_hash = ?,
           reset_token = NULL,
           reset_expires_at = NULL,
           reset_attempts = 0,
           reset_last_sent_at = NULL
       WHERE id = ?`,
      [passwordHash, user.id]
    );

    return res.json({
      success: true,
      message: 'Password changed successfully. Please sign in.'
    });

  } catch (err) {
    console.error('[Reset Password]', err.message);
    return res.status(500).json({
      success: false,
      message: 'Unable to reset password.'
    });
  }
});

// Login using email OR phone
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, phone, password } = req.body;
    const identifier = String(email || phone || '').trim();

    if (!identifier || !password) {
      return res.status(400).json({
        success: false,
        message: 'Email or phone number and password are required'
      });
    }

    const isEmail = identifier.includes('@');
    const column = isEmail ? 'email' : 'phone';
    const cleanIdentifier = isEmail
      ? identifier.toLowerCase()
      : identifier.replace(/\s+/g, '');

    const [u] = await q(
      `SELECT id, email, phone, password_hash, full_name, role,
              is_active, is_verified, sms_is_verified,
              points, level, badge
       FROM users WHERE ${column} = ?`,
      [cleanIdentifier]
    );

    if (!u || !u.is_active) {
      return res.status(401).json({
        success: false,
        message: 'Invalid credentials or inactive account'
      });
    }

    const validPw = await bcrypt.compare(password, u.password_hash);

    if (!validPw) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email/phone or password'
      });
    }

    const verified = isEmail ? u.is_verified : u.sms_is_verified;

    if (!verified) {
      return res.status(401).json({
        success: false,
        message: `Please verify your ${isEmail ? 'email' : 'phone number'} first.`
      });
    }

    const token = jwt.sign(
      {
        userId: u.id,
        email: u.email,
        role: u.role
      },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    await q('UPDATE users SET last_login = NOW() WHERE id = ?', [u.id]);

    return res.json({
      success: true,
      token,
      user: {
        id: u.id,
        email: u.email,
        phone: u.phone,
        full_name: u.full_name,
        role: u.role,
        points: u.points || 0,
        level: u.level || 1,
        badge: u.badge || 'Newcomer'
      }
    });

  } catch (err) {
    console.error('[Login]', err.message);
    res.status(500).json({
      success: false,
      message: 'Login failed'
    });
  }
});

// ========================
// CATEGORIES
// ========================
app.get('/api/categories', async (req, res) => {
  try {
    const cats = await q('SELECT id, name, description, sla_hours FROM categories WHERE is_active = 1 ORDER BY name');
    res.json({ success: true, categories: cats });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ========================
// CITIZEN REQUESTS
// ========================

// Submit request

app.post('/api/requests', authenticateToken, uploadRequestAttachments, async (req, res) => {
  let connection;
  let transactionStarted = false;
  let transactionCommitted = false;

  try {
    const {
      category_id,
      title,
      description,
      location_address,
      priority,
    } = req.body;

    if (!title || !description) {
      throw new Error('Title and description are required');
    }

    // Validate and securely process uploaded images
    for (const file of req.files || []) {
      try {
        await secureProcessImage(file.path, file.mimetype);

        const processedStats = await fs.promises.stat(file.path);
        file.size = processedStats.size;
      } catch (error) {
        throw new Error(`Invalid image file: ${file.originalname}`);
      }
    }

    // Check total processed attachment size
    const processedTotalSize = (req.files || []).reduce(
      (total, file) => total + file.size,
      0
    );

    if (processedTotalSize > MAX_TOTAL_SIZE) {
      throw new Error('Combined attachment size exceeds 25 MB');
    }

    const citizenId = req.user.userId;

    const refNum =
      'SCRS-' +
      Date.now().toString().slice(-6) +
      '-' +
      String(Math.floor(Math.random() * 100)).padStart(2, '0');

    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    // Create request
    const [result] = await connection.execute(
      `INSERT INTO requests (
        reference_number,
        citizen_id,
        category_id,
        title,
        description,
        location_address,
        priority,
        status,
        created_at,
        review_deadline,
        citizen_confirmed
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NOW(), DATE_ADD(NOW(), INTERVAL 24 HOUR), 0)`,
      [
        refNum,
        citizenId,
        category_id || null,
        title.trim(),
        description.trim(),
        location_address?.trim() || null,
        priority || 'medium',
      ]
    );

    const reqId = result.insertId;

    // Save attachments
    if (req.files?.length) {
      for (const file of req.files) {
        const fileUrl = `${BASE_URL}/uploads/${file.filename}`;

        await connection.execute(
          'INSERT INTO request_attachments (request_id, file_url, file_name, file_size, mime_type) VALUES (?, ?, ?, ?, ?)',
          [
            reqId,
            fileUrl,
            file.originalname,
            file.size,
            file.mimetype,
          ]
        );
      }
    }

    // Add request timeline entry
    await connection.execute(
      'INSERT INTO request_timeline (request_id, user_id, action, new_status, is_public, created_at) VALUES (?, ?, ?, ?, 1, NOW())',
      [reqId, citizenId, 'Request submitted', 'open']
    );

    // Fetch created request before committing
    const [createdRows] = await connection.execute(
      `SELECT
        r.id,
        r.reference_number,
        r.title,
        r.description,
        r.status,
        r.priority,
        r.location_address,
        r.created_at,
        r.updated_at,
        r.resolved_at,
        r.citizen_confirmed,
        r.citizen_confirmed_at,
        r.review_deadline,
        c.name AS category_name,
        c.id AS category_id
      FROM requests r
      LEFT JOIN categories c ON r.category_id = c.id
      WHERE r.id = ?`,
      [reqId]
    );

    const createdRequest = createdRows[0] || null;

    if (createdRequest) {
      const [attachments] = await connection.execute(
        'SELECT id, file_url, file_name, file_size FROM request_attachments WHERE request_id = ?',
        [reqId]
      );

      createdRequest.attachments = attachments;
      createdRequest.responses = [];
    }

    // Commit complete request transaction
    await connection.commit();
    transactionCommitted = true;

    // Award civic points after successful commit
    await awardPoints(citizenId, 10, 'Submitted a request');

    // Return successful response
    return res.status(201).json({
      success: true,
      message: 'Request submitted successfully',
      request_id: reqId,
      reference_number: refNum,
      request: createdRequest,
    });

  } catch (error) {
    if (transactionStarted && !transactionCommitted) {
      await connection.rollback().catch(() => {});
    }

    if (!transactionCommitted) {
      await Promise.all(
        (req.files || []).map(file =>
          fs.promises.unlink(file.path).catch(() => {})
        )
      );
    }

    console.error('[Request Submission Error]', error);

    if (!res.headersSent) {
      const errorMessage = String(error.message || '');

      const isValidationError =
        errorMessage === 'Title and description are required' ||
        errorMessage.startsWith('Invalid image file:') ||
        errorMessage === 'Combined attachment size exceeds 25 MB';

      res.status(isValidationError ? 400 : 500).json({
        success: false,
        message: isValidationError
          ? errorMessage
          : 'Unable to submit request. Please try again later.',
      });
    }

  } finally {
    if (connection) {
      connection.release();
    }
  }
});

// My requests (with images + responses + rating)
app.get('/api/requests/my-requests', authenticateToken, async (req, res) => {
  try {
    const citizenId = req.user.userId;
    const requests  = await q(
      `SELECT r.id, r.reference_number, r.title, r.description, r.status, r.priority,
              r.location_address, r.created_at, r.updated_at, r.resolved_at,
              r.citizen_confirmed, r.citizen_confirmed_at, r.review_deadline,
              c.name AS category_name, c.id AS category_id
       FROM requests r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.citizen_id = ?
       ORDER BY r.created_at DESC`,
      [citizenId]
    );

    for (const row of requests) {
      row.attachments = await q(
        'SELECT id, file_url, file_name, file_size FROM request_attachments WHERE request_id = ?',
        [row.id]
      );
      row.responses = await q(
        `SELECT rr.id, rr.message, rr.created_at, u.full_name AS admin_name
         FROM request_responses rr
         JOIN users u ON rr.admin_id = u.id
         WHERE rr.request_id = ? AND rr.is_public = 1
         ORDER BY rr.created_at ASC`,
        [row.id]
      );
      const [rating] = await q(
        'SELECT rating, feedback FROM request_ratings WHERE request_id = ? AND citizen_id = ?',
        [row.id, citizenId]
      );
      row.my_rating = rating || null;
    }

    res.json({ success: true, requests });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/requests/:id', authenticateToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const citizenId = req.user.userId;
    const [row] = await q(
      `SELECT r.id, r.reference_number, r.title, r.description, r.status, r.priority,
              r.location_address, r.created_at, r.updated_at, r.resolved_at,
              r.citizen_confirmed, r.citizen_confirmed_at, r.review_deadline,
              c.name AS category_name, c.id AS category_id
       FROM requests r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.id = ? AND r.citizen_id = ?`,
      [id, citizenId]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Request not found' });

    row.attachments = await q(
      'SELECT id, file_url, file_name, file_size FROM request_attachments WHERE request_id = ?',
      [id]
    );
    row.responses = await q(
      `SELECT rr.id, rr.message, rr.created_at, u.full_name AS admin_name
       FROM request_responses rr
       JOIN users u ON rr.admin_id = u.id
       WHERE rr.request_id = ? AND rr.is_public = 1
       ORDER BY rr.created_at ASC`,
      [id]
    );
    const [rating] = await q(
      'SELECT rating, feedback FROM request_ratings WHERE request_id = ? AND citizen_id = ?',
      [id, citizenId]
    );
    row.my_rating = rating || null;

    res.json({ success: true, request: row });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.put('/api/requests/:id', authenticateToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const citizenId = req.user.userId;
    const { category_id, title, description, location_address, priority } = req.body;
    if (!title || !description)
      return res.status(400).json({ success: false, message: 'Title and description are required' });

    const [existing] = await q('SELECT citizen_id, status FROM requests WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Request not found' });
    if (existing.citizen_id !== citizenId)
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    if (existing.status === 'resolved' || existing.status === 'rejected')
      return res.status(400).json({ success: false, message: 'Cannot edit a closed request' });

    await q(
      'UPDATE requests SET category_id = ?, title = ?, description = ?, location_address = ?, priority = ?, updated_at = NOW() WHERE id = ?',
      [category_id || null, title.trim(), description.trim(), location_address?.trim() || null, priority || 'medium', id]
    );

    const [updated] = await q(
      `SELECT r.id, r.reference_number, r.title, r.description, r.status, r.priority,
              r.location_address, r.created_at, r.updated_at, r.resolved_at,
              r.citizen_confirmed, r.citizen_confirmed_at, r.review_deadline,
              c.name AS category_name, c.id AS category_id
       FROM requests r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.id = ?`,
      [id]
    );
    if (updated) {
      updated.attachments = await q(
        'SELECT id, file_url, file_name, file_size FROM request_attachments WHERE request_id = ?',
        [id]
      );
      updated.responses = await q(
        `SELECT rr.id, rr.message, rr.created_at, u.full_name AS admin_name
         FROM request_responses rr
         JOIN users u ON rr.admin_id = u.id
         WHERE rr.request_id = ? AND rr.is_public = 1
         ORDER BY rr.created_at ASC`,
        [id]
      );
    }

    res.json({ success: true, request: updated || null });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/requests/:id', authenticateToken, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const citizenId = req.user.userId;
    const [existing] = await q('SELECT citizen_id, status FROM requests WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Request not found' });
    if (existing.citizen_id !== citizenId)
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    if (existing.status === 'resolved' || existing.status === 'rejected')
      return res.status(400).json({ success: false, message: 'Cannot delete a closed request' });

    await q('DELETE FROM request_attachments WHERE request_id = ?', [id]);
    await q('DELETE FROM request_timeline WHERE request_id = ?', [id]);
    await q('DELETE FROM request_responses WHERE request_id = ?', [id]);
    await q('DELETE FROM request_ratings WHERE request_id = ?', [id]);
    await q('DELETE FROM requests WHERE id = ?', [id]);

    res.json({ success: true, message: 'Request deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Confirm request submission details (within 24 hours)
app.post('/api/requests/:id/confirm', authenticateToken, async (req, res) => {
  try {
    const reqId     = parseInt(req.params.id);
    const citizenId = req.user.userId;
    const [existing] = await q(
      `SELECT id, status, citizen_confirmed, review_deadline
       FROM requests
       WHERE id = ? AND citizen_id = ?`,
      [reqId, citizenId]
    );
    if (!existing) return res.status(404).json({ success: false, message: 'Request not found' });
    if (existing.citizen_confirmed) return res.status(400).json({ success: false, message: 'Request is already confirmed' });
    if (!existing.review_deadline || new Date() > new Date(existing.review_deadline))
      return res.status(400).json({ success: false, message: 'Confirmation window has expired' });

    await q(
      'UPDATE requests SET citizen_confirmed = 1, citizen_confirmed_at = NOW() WHERE id = ?',
      [reqId]
    );
    await q(
      'INSERT INTO request_timeline (request_id, user_id, action, old_status, new_status, is_public, created_at) VALUES (?, ?, ?, ?, ?, 1, NOW())',
      [reqId, citizenId, 'Request confirmed by citizen', existing.status, existing.status]
    );

    res.json({ success: true, message: 'Request confirmed successfully' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Rate a request
app.post('/api/requests/:id/rate', authenticateToken, async (req, res) => {
  try {
    const reqId     = parseInt(req.params.id);
    const citizenId = req.user.userId;
    const { rating, feedback } = req.body;

    if (!rating || rating < 1 || rating > 5)
      return res.status(400).json({ success: false, message: 'Rating must be 1–5 stars' });

    const [existing] = await q('SELECT id FROM requests WHERE id = ? AND citizen_id = ?', [reqId, citizenId]);
    if (!existing) return res.status(404).json({ success: false, message: 'Request not found' });

    const [prev] = await q('SELECT id FROM request_ratings WHERE request_id = ? AND citizen_id = ?', [reqId, citizenId]);
    if (prev) {
      await q('UPDATE request_ratings SET rating = ?, feedback = ?, created_at = NOW() WHERE request_id = ? AND citizen_id = ?',
        [rating, feedback || null, reqId, citizenId]);
    } else {
      await q('INSERT INTO request_ratings (request_id, citizen_id, rating, feedback) VALUES (?, ?, ?, ?)',
        [reqId, citizenId, rating, feedback || null]);
      await awardPoints(citizenId, 5, 'Provided rating/feedback');
    }

    res.json({ success: true, message: 'Thank you for your feedback!' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// User profile / gamification
app.get('/api/user/profile', authenticateToken, async (req, res) => {
  try {
    const [u] = await q('SELECT id, email, full_name, points, level, badge, created_at FROM users WHERE id = ?', [req.user.userId]);
    if (!u) return res.status(404).json({ success: false, message: 'User not found' });
    res.json({ success: true, user: u });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ========================
// ADMIN ROUTES
// ========================

app.get('/api/admin/stats', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const [totalRows, openRows, inProgressRows, resolvedRows, rejectedRows] = await Promise.all([
      q('SELECT COUNT(*) AS n FROM requests'),
      q("SELECT COUNT(*) AS n FROM requests WHERE status = 'open'"),
      q("SELECT COUNT(*) AS n FROM requests WHERE status = 'in_progress'"),
      q("SELECT COUNT(*) AS n FROM requests WHERE status = 'resolved'"),
      q("SELECT COUNT(*) AS n FROM requests WHERE status = 'rejected'"),
    ]);

    res.json({
      success: true,
      stats: {
        total: totalRows[0]?.n || 0,
        open: openRows[0]?.n || 0,
        inProgress: inProgressRows[0]?.n || 0,
        resolved: resolvedRows[0]?.n || 0,
        rejected: rejectedRows[0]?.n || 0,
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/admin/requests', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await q(
      `SELECT r.id, r.reference_number, r.title, r.description, r.status, r.priority,
              r.location_address, r.created_at, r.updated_at, r.citizen_confirmed, r.citizen_confirmed_at,
              c.name AS category_name, c.id AS category_id,
              u.full_name AS citizen_name, u.email AS citizen_email, u.phone AS citizen_phone
       FROM requests r
       LEFT JOIN categories c ON r.category_id = c.id
       LEFT JOIN users u ON r.citizen_id = u.id
       ORDER BY r.created_at DESC`
    );
    res.json({ success: true, requests: rows });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/admin/requests/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const [row] = await q(
      `SELECT r.id, r.reference_number, r.title, r.description, r.status, r.priority,
              r.location_address, r.created_at, r.updated_at, r.citizen_confirmed, r.citizen_confirmed_at, r.review_deadline,
              c.name AS category_name, c.id AS category_id,
              u.id AS citizen_id, u.full_name AS citizen_name, u.email AS citizen_email, u.phone AS citizen_phone
       FROM requests r
       LEFT JOIN categories c ON r.category_id = c.id
       LEFT JOIN users u ON r.citizen_id = u.id
       WHERE r.id = ?`,
      [id]
    );
    if (!row) return res.status(404).json({ success: false, message: 'Request not found' });

    row.attachments = await q(
      'SELECT id, file_url, file_name, file_size FROM request_attachments WHERE request_id = ?', [id]
    );
    row.timeline = await q(
      `SELECT rt.action, rt.old_status, rt.new_status, rt.comment, rt.is_public, rt.created_at, u.full_name AS actor_name
       FROM request_timeline rt
       LEFT JOIN users u ON rt.user_id = u.id
       WHERE rt.request_id = ?
       ORDER BY rt.created_at DESC`,
      [id]
    );
    row.responses = await q(
      `SELECT rr.id, rr.message, rr.is_public, rr.created_at, u.full_name AS admin_name
       FROM request_responses rr
       JOIN users u ON rr.admin_id = u.id
       WHERE rr.request_id = ?
       ORDER BY rr.created_at DESC`,
      [id]
    );
    const [rating] = await q('SELECT rating, feedback, created_at FROM request_ratings WHERE request_id = ?', [id]);
    row.rating = rating || null;

    res.json({ success: true, request: row });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.put('/api/admin/requests/:id/status', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const id     = parseInt(req.params.id);
    const { status } = req.body;
    if (!['open','in_progress','resolved','rejected'].includes(status))
      return res.status(400).json({ success: false, message: 'Invalid status' });

    const [existing] = await q('SELECT status, citizen_id FROM requests WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Request not found' });

    await q(
      'UPDATE requests SET status = ?, updated_at = NOW(), resolved_at = ? WHERE id = ?',
      [status, status === 'resolved' ? new Date() : null, id]
    );
    await q(
      'INSERT INTO request_timeline (request_id, user_id, action, old_status, new_status, is_public, created_at) VALUES (?, ?, ?, ?, ?, 1, NOW())',
      [id, req.user.userId, 'Status updated', existing.status, status]
    );

    if (status === 'resolved' && existing.citizen_id)
      await awardPoints(existing.citizen_id, 20, 'Request resolved');

    res.json({ success: true, message: 'Status updated' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.put('/api/admin/requests/:id/priority', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const id     = parseInt(req.params.id);
    const { priority } = req.body;
    if (!['low','medium','high','urgent'].includes(priority))
      return res.status(400).json({ success: false, message: 'Invalid priority' });

    await q('UPDATE requests SET priority = ?, updated_at = NOW() WHERE id = ?', [priority, id]);
    await q(
      'INSERT INTO request_timeline (request_id, user_id, action, is_public, created_at) VALUES (?, ?, ?, 0, NOW())',
      [id, req.user.userId, `Priority set to ${priority}`]
    );
    res.json({ success: true, message: 'Priority updated' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Admin private note (not visible to citizen)
app.post('/api/admin/requests/:id/notes', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const id   = parseInt(req.params.id);
    const { note } = req.body;
    if (!note?.trim()) return res.status(400).json({ success: false, message: 'Note cannot be empty' });

    await q(
      'INSERT INTO request_timeline (request_id, user_id, action, comment, is_public, created_at) VALUES (?, ?, ?, ?, 0, NOW())',
      [id, req.user.userId, 'Internal note', note.trim()]
    );
    res.json({ success: true, message: 'Note saved successfully' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Admin public response (visible to citizen, sends email)
app.post('/api/admin/requests/:id/response', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const id  = parseInt(req.params.id);
    const { message } = req.body;
    if (!message?.trim()) return res.status(400).json({ success: false, message: 'Response message cannot be empty' });

    await q(
      'INSERT INTO request_responses (request_id, admin_id, message, is_public, created_at) VALUES (?, ?, ?, 1, NOW())',
      [id, req.user.userId, message.trim()]
    );
    await q(
      'INSERT INTO request_timeline (request_id, user_id, action, comment, is_public, created_at) VALUES (?, ?, ?, ?, 1, NOW())',
      [id, req.user.userId, 'Official response posted', message.trim()]
    );

    // Notify citizen by email
    const [reqData] = await q(
      `SELECT r.reference_number, u.email AS citizen_email, u.full_name AS citizen_name
       FROM requests r JOIN users u ON r.citizen_id = u.id WHERE r.id = ?`,
      [id]
    );
    if (reqData) await sendResponseNotification(reqData.citizen_email, reqData.citizen_name, reqData.reference_number, message.trim());

    res.json({ success: true, message: 'Response posted and citizen notified by email' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/admin/requests/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [existing] = await q('SELECT id FROM requests WHERE id = ?', [id]);
    if (!existing) return res.status(404).json({ success: false, message: 'Request not found' });

    await q('DELETE FROM request_attachments WHERE request_id = ?', [id]);
    await q('DELETE FROM request_timeline WHERE request_id = ?', [id]);
    await q('DELETE FROM request_responses WHERE request_id = ?', [id]);
    await q('DELETE FROM request_ratings WHERE request_id = ?', [id]);
    await q('DELETE FROM requests WHERE id = ?', [id]);

    res.json({ success: true, message: 'Request deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ========================
// DATABASE INIT
// ========================
async function initDb() {
  const safeExec = async (sql) => { try { await pool.query(sql); } catch (_) {} };

  await safeExec('ALTER TABLE users ADD COLUMN IF NOT EXISTS points INT DEFAULT 0');
  await safeExec("ALTER TABLE users ADD COLUMN IF NOT EXISTS level INT DEFAULT 1");
  await safeExec("ALTER TABLE users ADD COLUMN IF NOT EXISTS badge VARCHAR(50) DEFAULT 'Newcomer'");
  await safeExec('ALTER TABLE request_timeline ADD COLUMN IF NOT EXISTS is_public TINYINT(1) DEFAULT 1');
  await safeExec('ALTER TABLE requests ADD COLUMN IF NOT EXISTS citizen_confirmed TINYINT(1) DEFAULT 0');
  await safeExec('ALTER TABLE requests ADD COLUMN IF NOT EXISTS citizen_confirmed_at TIMESTAMP NULL');
  await safeExec('ALTER TABLE requests ADD COLUMN IF NOT EXISTS review_deadline TIMESTAMP NULL');

  await safeExec(`
    CREATE TABLE IF NOT EXISTS request_responses (
      id         INT PRIMARY KEY AUTO_INCREMENT,
      request_id INT NOT NULL,
      admin_id   INT NOT NULL,
      message    TEXT NOT NULL,
      is_public  TINYINT(1) DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_req (request_id),
      FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
    )`);

  await safeExec(`
    CREATE TABLE IF NOT EXISTS request_ratings (
      id         INT PRIMARY KEY AUTO_INCREMENT,
      request_id INT NOT NULL,
      citizen_id INT NOT NULL,
      rating     INT NOT NULL,
      feedback   TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_rating (request_id, citizen_id),
      FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
    )`);

  console.log('[DB] Schema ready');
}

// ========================
// START
// ========================
app.use((err, req, res, next) => {
  console.error('[Unhandled Error]', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ success: false, message: 'Internal server error' });
});

if (require.main === module) {
  app.listen(PORT, async () => {
    console.log(`SCRS API running on port ${PORT}`);
    await initDb().catch(err =>
      console.error('[DB] Init failed:', err.message)
    );
  });
}

module.exports = {
  app,
  secureProcessImage,
  getFileType,
  uploadRequestAttachments,
  pool,
  initDb,
};
