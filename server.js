const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const profileRoutes = require('./routes/profile');
const jobRoutes = require('./routes/jobs');
const testRoutes = require('./routes/test');
const adminRoutes = require('./routes/admin');
const interviewRoutes = require('./routes/interview');
const compilerRoutes = require('./routes/compiler');
const seedJobs = require('./data/sampleJobs');
const User = require('./models/User');

const app = express();

// Middleware
const allowedOrigins = [
    process.env.FRONTEND_URL,
    'http://localhost:5173',
    'http://localhost:3000'
].filter(Boolean);

app.use(cors({
    origin: (origin, callback) => {
        // Allow requests with no origin (like mobile apps or curl)
        if (!origin) return callback(null, true);
        
        const isVercel = origin.endsWith('.vercel.app');
        const isLocal = origin.includes('localhost') || origin.includes('127.0.0.1');

        if (origin === process.env.FRONTEND_URL || isVercel || isLocal) {
            callback(null, true);
        } else {
            console.log('🚫 CORS Blocked Origin:', origin);
            callback(new Error('Not allowed by CORS'));
        }
    },
    credentials: true
}));
app.use(express.json({ limit: '10mb' }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/test', testRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/interview', interviewRoutes);
app.use('/api/compiler', compilerRoutes);

// Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Seed default admin account
async function seedAdmin() {
    try {
        const existing = await User.findOne({ email: 'admin@recruit.com', role: 'admin' });
        if (!existing) {
            const hashedPassword = await bcrypt.hash('admin123', 10);
            await User.create({
                email: 'admin@recruit.com',
                password: hashedPassword,
                role: 'admin',
                name: 'Admin',
                profileCompleted: true,
            });
            console.log('👤 Default admin created (admin@recruit.com / admin123)');
        }
    } catch (err) {
        console.error('Admin seed error:', err.message);
    }
}

// Connect to MongoDB and start server
const PORT = process.env.PORT || 5000;

mongoose
    .connect(process.env.MONGO_DB_URL)
    .then(async () => {
        console.log('✅ MongoDB connected');
        await seedJobs();
        await seedAdmin();
        app.listen(PORT, () => {
            console.log(`🚀 Server running on http://localhost:${PORT}`);
        });
    })
    .catch((err) => {
        console.error('❌ MongoDB connection error:', err.message);
        process.exit(1);
    });
