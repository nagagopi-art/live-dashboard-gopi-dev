import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { nanoid } from 'nanoid';
import crypto from 'crypto';

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';
const JWT_EXPIRY = process.env.JWT_EXPIRY || '24h';
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || 'your-32-char-encryption-key-change-in-prod';
const ENCRYPTION_IV = process.env.ENCRYPTION_IV || 'your-16-char-iv-change-in-prod';
const SALT_ROUNDS = 10;

// Ensure key is exactly 32 bytes for AES-256
const getEncryptionKey = () => {
    const key = ENCRYPTION_KEY;
    if (key.length !== 32) {
        // Pad or truncate to exactly 32 characters
        return key.padEnd(32, '0').substring(0, 32);
    }
    return key;
};

// Ensure IV is exactly 16 bytes for AES-256-CBC
const getEncryptionIV = () => {
    const iv = ENCRYPTION_IV;
    if (iv.length !== 16) {
        // Pad or truncate to exactly 16 characters
        return iv.padEnd(16, '0').substring(0, 16);
    }
    return iv;
};

export const hashPassword = async (password) => {
    return await bcrypt.hash(password, SALT_ROUNDS);
};

export const comparePassword = async (password, hash) => {
    return await bcrypt.compare(password, hash);
};

export const encryptClientSecret = (secret) => {
    const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(getEncryptionKey()), Buffer.from(getEncryptionIV()));
    let encrypted = cipher.update(secret, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    return encrypted;
};

export const decryptClientSecret = (encryptedSecret) => {
    const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(getEncryptionKey()), Buffer.from(getEncryptionIV()));
    let decrypted = decipher.update(encryptedSecret, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
};

export const generateClientId = () => {
    return `${nanoid(32)}`;
};

export const generateClientSecret = () => {
    return `${nanoid(32)}`;
};

export const generateJWT = (payload) => {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRY });
};

export const verifyJWT = (token) => {
    try {
        return jwt.verify(token, JWT_SECRET);
    } catch (error) {
        return null;
    }
};

export const validateEmail = (email) => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
};

export const validatePassword = (password) => {
    if (password.length < 8) {
        return { valid: false, message: 'Password must be at least 8 characters long' };
    }
    if (!/[A-Z]/.test(password)) {
        return { valid: false, message: 'Password must contain at least one uppercase letter' };
    }
    if (!/[a-z]/.test(password)) {
        return { valid: false, message: 'Password must contain at least one lowercase letter' };
    }
    if (!/[0-9]/.test(password)) {
        return { valid: false, message: 'Password must contain at least one number' };
    }
    return { valid: true };
};

export const extractTokenFromHeader = (authHeader) => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return null;
    }
    return authHeader.substring(7);
};
