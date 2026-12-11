CREATE TYPE "Plan401kEstimateKind" AS ENUM ('CALIBRATED', 'DIRECT', 'RETROSPECTIVE');

CREATE TABLE "Plan401kFund" (
    "symbolProfileId" TEXT NOT NULL,
    "proxySymbol" TEXT,
    "priorProxySymbol" TEXT,
    "proxyEffectiveDate" TIMESTAMP(3),
    "lastRefreshAt" TIMESTAMP(3),
    "lastError" TEXT,
    CONSTRAINT "Plan401kFund_pkey" PRIMARY KEY ("symbolProfileId")
);

CREATE TABLE "Plan401kNav" (
    "symbolProfileId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "marketPrice" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Plan401kNav_pkey" PRIMARY KEY ("symbolProfileId", "date")
);

CREATE TABLE "Plan401kEstimate" (
    "symbolProfileId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "marketPrice" DOUBLE PRECISION NOT NULL,
    "kind" "Plan401kEstimateKind" NOT NULL,
    "proxySymbol" TEXT NOT NULL,
    "proxyQuoteAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Plan401kEstimate_pkey" PRIMARY KEY ("symbolProfileId", "date")
);

CREATE TABLE "Plan401kDistribution" (
    "symbolProfileId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Plan401kDistribution_pkey" PRIMARY KEY ("symbolProfileId", "date")
);

CREATE INDEX "Plan401kNav_date_idx" ON "Plan401kNav"("date");
CREATE INDEX "Plan401kEstimate_date_idx" ON "Plan401kEstimate"("date");

ALTER TABLE "Plan401kFund" ADD CONSTRAINT "Plan401kFund_symbolProfileId_fkey"
    FOREIGN KEY ("symbolProfileId") REFERENCES "SymbolProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Plan401kNav" ADD CONSTRAINT "Plan401kNav_symbolProfileId_fkey"
    FOREIGN KEY ("symbolProfileId") REFERENCES "Plan401kFund"("symbolProfileId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Plan401kEstimate" ADD CONSTRAINT "Plan401kEstimate_symbolProfileId_fkey"
    FOREIGN KEY ("symbolProfileId") REFERENCES "Plan401kFund"("symbolProfileId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Plan401kDistribution" ADD CONSTRAINT "Plan401kDistribution_symbolProfileId_fkey"
    FOREIGN KEY ("symbolProfileId") REFERENCES "Plan401kFund"("symbolProfileId") ON DELETE CASCADE ON UPDATE CASCADE;
