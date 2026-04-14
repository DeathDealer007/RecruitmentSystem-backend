const express = require('express');
const router = express.Router();
const { GoogleGenerativeAI } = require('@google/generative-ai');
const auth = require('../middleware/auth');
const Application = require('../models/Application');

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

const SYSTEM_PROMPT = `You are a senior technical interviewer at a top tech company. You are conducting a technical interview with a software engineering candidate.

Your behavior:
- Ask one question at a time and wait for the candidate's response
- Start by introducing yourself and asking the candidate to introduce themselves
- Ask a mix of: behavioral questions, system design questions, and technical concept questions
- Be professional, encouraging, and conversational
- Follow up on interesting answers with deeper questions
- Keep your responses concise (2-3 sentences max for follow-ups)
- After about 6-8 questions total, you can wrap up the interview

Important: Do NOT ask coding questions (those were already tested). Focus on:
1. Problem-solving approach and thought process
2. System design (e.g., design a URL shortener, chat system)
3. Technical concepts (databases, APIs, OOP, etc.)
4. Behavioral questions (teamwork, challenges, leadership)
5. Project experience and technical depth`;

const EVALUATION_PROMPT = `Based on the technical interview transcript and computer vision metrics below, evaluate the candidate out of 100 marks total.

Scoring Breakdown (MUST TOTAL 100):
1. Content (50 marks): Quality of technical answers, problem-solving, and depth.
2. Attire (10 marks): Professionalism of appearance (base this on the metrics/snapshots description).
3. Confidence (10 marks): Steadiness, pace of heart, and overall composure.
4. Pronunciation & Grammar (10 marks): Clarity of speech and language proficiency.
5. Eye Tracing (20 marks): Maintenance of eye contact with the screen.

Respond in EXACTLY this JSON format (no markdown, no code blocks):
{
    "score": {
        "content": <number 0-50>,
        "attire": <number 0-10>,
        "confidence": <number 0-10>,
        "pronunciationGrammar": <number 0-10>,
        "eyeTracing": <number 0-20>,
        "total": <sum of all above 0-100>
    },
    "feedback": "<2-3 sentence evaluation>",
    "strengths": ["<strength1>", "<strength2>"],
    "improvements": ["<area1>", "<area2>"]
}

METRICS & TRANSCRIPT:
`;

// POST /api/interview/start/:applicationId — Start AI interview
router.post('/start/:applicationId', auth, async (req, res) => {
    try {
        const application = await Application.findOne({
            _id: req.params.applicationId,
            userId: req.user.id,
        }).populate('jobId').populate('userId', 'name email');

        if (!application) {
            return res.status(404).json({ message: 'Application not found' });
        }

        // Removed codingPassed requirement for testing/as per flow if needed, 
        // but let's keep it based on isShortlistedForInterview
        if (!application.isShortlistedForInterview) {
            return res.status(400).json({ message: 'You must be shortlisted for interview first' });
        }

        if (application.interviewScore !== null) {
            return res.status(400).json({
                message: 'Interview already completed',
                score: application.interviewScore,
            });
        }

        // Start the interview with Gemini
        const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });

        const candidateName = application.userId?.name || 'the candidate';
        const jobTitle = application.jobId?.title || 'Software Engineer';

        const chat = model.startChat({
            history: [
                {
                    role: 'user',
                    parts: [{ text: `${SYSTEM_PROMPT}\n\nThe candidate's name is ${candidateName}. They are applying for the position of ${jobTitle}. Start the interview now with a greeting and your first question.` }],
                },
            ],
        });

        const result = await chat.sendMessage('Begin the interview.');
        const interviewerMessage = result.response.text();

        // Save the opening message
        application.interviewTranscript = [{
            role: 'interviewer',
            content: interviewerMessage,
            timestamp: new Date(),
        }];
        await application.save();

        res.json({
            message: 'Interview started',
            interviewerMessage,
            transcript: application.interviewTranscript,
        });
    } catch (err) {
        console.error('Interview start error:', err.message);
        res.status(500).json({ message: 'Failed to start interview: ' + err.message });
    }
});

// POST /api/interview/analyze-frame/:applicationId — Forward live frame to Python AI
router.post('/analyze-frame/:applicationId', auth, async (req, res) => {
    try {
        const { frame } = req.body;
        const axios = require('axios');
        const pythonUrl = process.env.PYTHON_CV_URL || 'http://localhost:8000/analyze';
        
        const response = await axios.post(pythonUrl, new URLSearchParams({
            applicationId: req.params.applicationId,
            frame
        }), {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        });

        res.json(response.data);
    } catch (err) {
        // Fallback for UI if service is down during development
        res.json({ status: 'fallback', metrics: { gaze_confidence: 100, posture_score: 100 } });
    }
});

// POST /api/interview/message/:applicationId — Send message during interview
router.post('/message/:applicationId', auth, async (req, res) => {
    try {
        const { message, cvMetrics } = req.body;

        if (!message || !message.trim()) {
            return res.status(400).json({ message: 'Message is required' });
        }

        const application = await Application.findOne({
            _id: req.params.applicationId,
            userId: req.user.id,
        }).populate('jobId').populate('userId', 'name email');

        if (!application) return res.status(404).json({ message: 'Application not found' });
        if (application.interviewScore !== null) return res.status(400).json({ message: 'Interview already completed' });

        // Build chat history from transcript
        const history = [];
        const candidateName = application.userId?.name || 'the candidate';
        const jobTitle = application.jobId?.title || 'Software Engineer';

        history.push({
            role: 'user',
            parts: [{ text: `${SYSTEM_PROMPT}\n\nThe candidate's name is ${candidateName}. They are applying for ${jobTitle}. Start the interview.` }],
        });

        for (const entry of application.interviewTranscript) {
            if (entry.role === 'interviewer') {
                history.push({ role: 'model', parts: [{ text: entry.content }] });
            } else {
                history.push({ role: 'user', parts: [{ text: entry.content }] });
            }
        }

        const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
        const chat = model.startChat({ history });

        const result = await chat.sendMessage(message);
        const interviewerReply = result.response.text();

        application.interviewTranscript.push(
            { role: 'candidate', content: message, timestamp: new Date() },
            { role: 'interviewer', content: interviewerReply, timestamp: new Date() }
        );
        await application.save();

        res.json({
            interviewerMessage: interviewerReply,
            transcript: application.interviewTranscript,
        });
    } catch (err) {
        console.error('Interview message error:', err.message);
        res.status(500).json({ message: 'Failed to process message: ' + err.message });
    }
});

// POST /api/interview/end/:applicationId — End interview and get evaluation
router.post('/end/:applicationId', auth, async (req, res) => {
    try {
        const { cvMetrics, snapshots } = req.body;
        const application = await Application.findOne({
            _id: req.params.applicationId,
            userId: req.user.id,
        });

        if (!application) return res.status(404).json({ message: 'Application not found' });
        if (application.interviewScore && application.interviewScore.total > 0) {
            return res.status(400).json({ message: 'Interview already evaluated' });
        }

        const transcriptText = application.interviewTranscript
            .map(t => `${t.role === 'interviewer' ? 'Interviewer' : 'Candidate'}: ${t.content}`)
            .join('\n\n');

        const metricsString = `
            COMPUTER VISION METRICS:
            Average Confidence: ${cvMetrics?.confidence || 80}%
            Gaze/Eye Tracking Status: ${cvMetrics?.gazeStatus || 'Mixed'}
            Number of Snapshots analyzed: ${snapshots?.length || 0}
        `;

        const model = genAI.getGenerativeModel({ model: 'gemini-1.5-flash' });
        const evalResult = await model.generateContent(EVALUATION_PROMPT + metricsString + "\n\nTRANSCRIPT:\n" + transcriptText);
        const evalText = evalResult.response.text();

        let evaluation;
        try {
            const cleanedText = evalText.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
            evaluation = JSON.parse(cleanedText);
        } catch (parseErr) {
            console.error('Failed to parse evaluation:', evalText);
            evaluation = {
                score: { 
                    content: 25, attire: 5, confidence: 5, pronunciationGrammar: 5, eyeTracing: 10, total: 50 
                },
                feedback: 'Evaluation parsing error. Score estimated.',
                strengths: ['Interview completed'],
                improvements: ['Technical Parse Failed']
            };
        }

        application.interviewScore = evaluation.score;
        application.interviewPassed = evaluation.score.total >= 60;
        application.interviewFeedback = evaluation.feedback;
        application.currentStage = 'completed';
        application.overallResult = evaluation.score.total >= 60 ? 'selected' : 'interview_failed';
        await application.save();

        res.json({
            message: 'Evaluation complete',
            score: evaluation.score,
            feedback: evaluation.feedback,
            strengths: evaluation.strengths,
            improvements: evaluation.improvements,
        });
    } catch (err) {
        console.error('Interview end error:', err);
        res.status(500).json({ message: 'Failed to evaluate interview' });
    }
});

// GET /api/interview/transcript/:applicationId — Get interview transcript
router.get('/transcript/:applicationId', auth, async (req, res) => {
    try {
        const application = await Application.findOne({
            _id: req.params.applicationId,
            userId: req.user.id,
        });

        if (!application) {
            return res.status(404).json({ message: 'Application not found' });
        }

        res.json({
            transcript: application.interviewTranscript,
            score: application.interviewScore,
            passed: application.interviewPassed,
            feedback: application.interviewFeedback,
        });
    } catch (err) {
        console.error('Get transcript error:', err);
        res.status(500).json({ message: 'Server error' });
    }
});

module.exports = router;
