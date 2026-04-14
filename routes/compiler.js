const express = require('express');
const router = express.Router();
const axios = require('axios');
const auth = require('../middleware/auth');

const LANGUAGE_MAP = {
    python: 71, // Python 3.11.2 (Judge0)
    cpp: 54,    // C++ (GCC 9.2.0)
    java: 62,   // Java (OpenJDK 13.0.1)
};

// POST /api/compiler/execute — Execute code via Judge0 API
router.post('/execute', auth, async (req, res) => {
    try {
        const { language, code, testCase } = req.body;
        // Local Judge0 doesn't require RapidAPI keys
        const apiHost = process.env.JUDGE0_HOST || 'http://localhost:2358';

        if (!language || !code) {
            return res.status(400).json({ message: 'Language and code are required' });
        }

        const languageId = LANGUAGE_MAP[language];
        if (!languageId) {
            return res.status(400).json({ message: 'Unsupported language' });
        }

        let fullCode = code;
        if (testCase) {
            const toLiteral = (val, lang) => {
                if (lang === 'python') {
                    if (val === true) return 'True';
                    if (val === false) return 'False';
                    if (val === null) return 'None';
                    if (typeof val === 'object') return JSON.stringify(val);
                    if (typeof val === 'string') return `"${val}"`;
                    return String(val);
                } else if (lang === 'cpp') {
                    if (val === true) return 'true';
                    if (val === false) return 'false';
                    if (val === null) return 'NULL';
                    if (Array.isArray(val)) {
                        return `{${val.map(v => toLiteral(v, 'cpp')).join(', ')}}`;
                    }
                    if (typeof val === 'string') return `"${val}"`;
                    return String(val);
                } else { // Java
                    if (val === true) return 'true';
                    if (val === false) return 'false';
                    if (val === null) return 'null';
                    if (Array.isArray(val)) {
                        return `{${val.map(v => toLiteral(v, 'java')).join(', ')}}`;
                    }
                    if (typeof val === 'string') return `"${val}"`;
                    return String(val);
                }
            };

            const inputLiteral = toLiteral(testCase.input, language);

            if (language === 'python') {
                fullCode += `\nimport json\nprint('Test Case Output:', solution(${inputLiteral}))`;
            } else if (language === 'cpp') {
                fullCode = `#include <iostream>\n#include <string>\n#include <vector>\nusing namespace std;\n${code}\nint main(){ Solution sol; cout << "Test Case Output: " << sol.solution(${inputLiteral}) << endl; return 0; }`;
            } else if (language === 'java') {
                fullCode = `import java.util.*;\n${code}\npublic class Main { public static void main(String[] args) { Solution sol = new Solution(); System.out.println("Test Case Output: " + sol.solution(${inputLiteral})); } }`;
            }
        }

        // Base64 encode for Judge0
        const encodedCode = Buffer.from(fullCode).toString('base64');

        try {
            const response = await axios.post(`${apiHost}/submissions`, {
                source_code: encodedCode,
                language_id: languageId,
            }, {
                params: { base64_encoded: 'true', wait: 'true' },
                headers: {
                    'Content-Type': 'application/json'
                }
            });

            const { stdout, stderr, compile_output, status } = response.data;
            
            // Decode results
            const decode = (str) => str ? Buffer.from(str, 'base64').toString('utf-8') : '';
            
            res.json({
                stdout: decode(stdout),
                stderr: decode(stderr) || decode(compile_output), // Include compilation errors
                status: status.description,
                time: response.data.time,
                memory: response.data.memory
            });
        } catch (apiErr) {
            console.error('Judge0 API Error:', apiErr.response?.data || apiErr.message);
            res.status(500).json({ message: 'Code execution service failed: ' + (apiErr.response?.data?.message || apiErr.message) });
        }
    } catch (err) {
        console.error('Compiler internal error:', err.message);
        res.status(500).json({ message: 'Internal server error during execution' });
    }
});

module.exports = router;
