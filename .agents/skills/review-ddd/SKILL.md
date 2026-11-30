---
name: review-ddd
description: Review the staged TS Coverage Improver implementation for domain-driven layering and a framework-independent business model. Return findings for this requirement.
metadata:
  checks: "stageclaims layers policy lifecycle"
---

# Domain-driven design

Review whether the staged change preserves this requirement. Start at `backend/src/domain`, application ports and the server/worker composition roots. Follow changed callers and tests when they affect the result.

1. Trace a business rule inward from HTTP and outward through a persistence port. Domain code must stand alone; application use cases must depend on abstractions for external work. Inspect imports, including type-only imports and re-exports.
2. Identify entities by identity and lifecycle (job and measured snapshot), value objects by value and invariants (path and line counts), and domain policies by decisions (eligibility, verified gain and legal transitions). TypeScript interfaces and pure functions can express these roles.
3. Check where invalid measurements or impossible job transitions are rejected. Verify the production paths actually use those rules. Inspect alternate paths such as restart and queued claims separately.
4. Confirm Nest wiring and SQLite serialization can change independently of the business rules. Demonstrate a domain decision without HTTP, a database, Docker or GitHub.

Apply the [staged review procedure](../../../docs/reviews/procedure.md). Record a verdict, a concrete code or test reference, and any missing evidence. This skill only assesses its stated requirement.

Research basis: [Microsoft domain modeling and dependency direction](https://learn.microsoft.com/en-us/dotnet/architecture/microservices/microservice-ddd-cqrs-patterns/ddd-oriented-microservice) · [Nest custom providers](https://docs.nestjs.com/fundamentals/custom-providers).
