#!/bin/bash

# VeraOS Pre-Commit Security Check
# This script runs locally before commits to catch security issues early

set -e

echo "🔒 Running VeraOS security checks..."

FINDINGS=0

# Check for accidentally staged sensitive files
echo "Checking for sensitive files..."
SENSITIVE_PATTERNS=(
  "\.pem$"
  "\.key$"
  "_rsa$"
  "_dsa$"
  "credentials\.json$"
  "secrets\.(json|yml|yaml)$"
  "\.stellar-secret$"
  "stellar-keys\.json$"
  "telegram-bot-token"
  "\.env$"
  "\.env\.local$"
  "\.env\.production$"
)

for pattern in "${SENSITIVE_PATTERNS[@]}"; do
  if git diff --cached --name-only | grep -qE "$pattern"; then
    echo "❌ BLOCKED: Attempting to commit sensitive file matching pattern: $pattern"
    echo "   Please remove it from staging: git reset HEAD <file>"
    FINDINGS=$((FINDINGS + 1))
  fi
done

# Check for Stellar secret keys in staged content
echo "Scanning for Stellar secret keys..."
if git diff --cached | grep -qE '\bS[A-Z2-7]{55}\b'; then
  echo "❌ BLOCKED: Stellar secret key detected in staged changes"
  echo "   Secret keys should NEVER be committed. Use environment variables."
  FINDINGS=$((FINDINGS + 1))
fi

# Check for AWS keys
echo "Scanning for AWS keys..."
if git diff --cached | grep -qE 'AKIA[0-9A-Z]{16}'; then
  echo "❌ BLOCKED: AWS access key detected in staged changes"
  FINDINGS=$((FINDINGS + 1))
fi

# Check for private keys
echo "Scanning for private keys..."
if git diff --cached | grep -qE '-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----'; then
  echo "❌ BLOCKED: Private key detected in staged changes"
  FINDINGS=$((FINDINGS + 1))
fi

# Check for JWT tokens
echo "Scanning for JWT tokens..."
if git diff --cached | grep -qE 'eyJ[a-zA-Z0-9_-]+\.eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+'; then
  echo "❌ BLOCKED: JWT token detected in staged changes"
  FINDINGS=$((FINDINGS + 1))
fi

# Check for suspicious base64 eval patterns
echo "Scanning for obfuscated code..."
if git diff --cached | grep -qiE 'eval\s*\(\s*(atob|Buffer\.from.*base64)'; then
  echo "⚠️  WARNING: Base64-encoded eval pattern detected"
  echo "   This is often used in malware. Please verify this is legitimate."
  FINDINGS=$((FINDINGS + 1))
fi

# Check for suspicious network patterns in package.json
if git diff --cached --name-only | grep -q "package.json"; then
  echo "Checking package.json for suspicious patterns..."
  
  if git diff --cached package.json | grep -qE '\+(.*)(curl|wget|bash|sh\b).*http'; then
    echo "⚠️  WARNING: Network command added to package.json scripts"
    echo "   Please verify this is legitimate and not malware."
    FINDINGS=$((FINDINGS + 1))
  fi
fi

# Report results
if [ $FINDINGS -eq 0 ]; then
  echo "✅ All security checks passed"
  exit 0
else
  echo ""
  echo "❌ Found $FINDINGS security issue(s)"
  echo ""
  echo "To bypass this check (NOT RECOMMENDED):"
  echo "  git commit --no-verify"
  echo ""
  exit 1
fi
