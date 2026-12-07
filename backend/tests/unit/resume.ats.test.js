const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { calculateAtsScore } = require("../../src/controllers/resume.controller");

describe("Resume ATS Scoring Unit Tests", () => {
  it("returns default score 60 for missing or non-object parsed data", () => {
    assert.equal(calculateAtsScore(null), 60);
    assert.equal(calculateAtsScore(undefined), 60);
    assert.equal(calculateAtsScore("invalid"), 60);
  });

  it("enforces minimum floor of 30 for sparse resumes", () => {
    assert.equal(calculateAtsScore({ candidate: { name: "A" }, skills: [] }), 30);
  });

  it("scores a complete resume with metrics, categorized skills, education, and projects up to 100", () => {
    const richResume = {
      candidate: {
        name: "Garv Modi",
        email: "garv@example.com",
        phone: "9876543210",
        location: "Ahmedabad"
      },
      summary: "Senior fullstack software engineer with 5+ years building distributed Node.js and React platforms at scale.",
      experience: [
        {
          role: "Senior Software Engineer",
          company: "TechCorp",
          description: ["Reduced API p99 latency by 45% for 200k daily active users using Redis caching."]
        },
        {
          role: "Software Engineer",
          company: "StartUp",
          description: "Built microservices and CI/CD pipelines."
        }
      ],
      skills: {
        languages: ["JavaScript", "TypeScript", "Python", "SQL", "Go"],
        frameworks: ["React", "Node.js", "Express", "FastAPI", "Next.js"],
        infra: ["Docker", "Kubernetes", "AWS", "Redis", "MongoDB"]
      },
      education: [{ degree: "B.Tech", field: "Computer Science", institution: "Nirma University" }],
      projects: [{ name: "PrepBuddy" }],
      certifications: ["AWS Solutions Architect"]
    };

    assert.equal(calculateAtsScore(richResume), 100);
  });
});
