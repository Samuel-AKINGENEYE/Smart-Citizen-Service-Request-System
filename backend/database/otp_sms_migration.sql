USE smart_city;
ALTER TABLE users
MODIFY COLUMN email VARCHAR(255) NULL;

-- Make phone number optional
ALTER TABLE users
MODIFY COLUMN phone VARCHAR(20) NULL;

-- Email OTP security fields
ALTER TABLE users
ADD COLUMN otp_attempts INT DEFAULT 0,
ADD COLUMN otp_last_sent_at TIMESTAMP NULL;

-- SMS OTP fields
ALTER TABLE users
ADD COLUMN sms_otp_code VARCHAR(6) NULL,
ADD COLUMN sms_otp_expires_at TIMESTAMP NULL,
ADD COLUMN sms_is_verified BOOLEAN DEFAULT FALSE,
ADD COLUMN sms_otp_attempts INT DEFAULT 0,
ADD COLUMN sms_otp_last_sent_at TIMESTAMP NULL;
