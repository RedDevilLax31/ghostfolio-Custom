CREATE TYPE "EquityAwardType" AS ENUM ('RSU', 'OPTION');
CREATE TYPE "EquityAwardAdjustmentType" AS ENUM ('DELIVERED', 'EXERCISED', 'FORFEITED');

CREATE TABLE "EquityAward" (
    "id" TEXT NOT NULL,
    "backupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT,
    "accountUserId" TEXT,
    "symbolProfileId" TEXT NOT NULL,
    "type" "EquityAwardType" NOT NULL,
    "employer" TEXT NOT NULL,
    "grantDate" TIMESTAMP(3) NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "grantPrice" DOUBLE PRECISION NOT NULL,
    "strikePrice" DOUBLE PRECISION,
    "expirationDate" TIMESTAMP(3),
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EquityAward_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EquityAwardVesting" (
    "id" TEXT NOT NULL,
    "awardId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "EquityAwardVesting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EquityAwardAdjustment" (
    "id" TEXT NOT NULL,
    "awardId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "type" "EquityAwardAdjustmentType" NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    CONSTRAINT "EquityAwardAdjustment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EquityAward_userId_backupId_key" ON "EquityAward"("userId", "backupId");
CREATE INDEX "EquityAward_userId_idx" ON "EquityAward"("userId");
CREATE INDEX "EquityAward_accountId_accountUserId_idx" ON "EquityAward"("accountId", "accountUserId");
CREATE INDEX "EquityAward_symbolProfileId_idx" ON "EquityAward"("symbolProfileId");
CREATE INDEX "EquityAwardVesting_awardId_date_idx" ON "EquityAwardVesting"("awardId", "date");
CREATE INDEX "EquityAwardAdjustment_awardId_date_idx" ON "EquityAwardAdjustment"("awardId", "date");

ALTER TABLE "EquityAward" ADD CONSTRAINT "EquityAward_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EquityAward" ADD CONSTRAINT "EquityAward_accountId_accountUserId_fkey" FOREIGN KEY ("accountId", "accountUserId") REFERENCES "Account"("id", "userId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EquityAward" ADD CONSTRAINT "EquityAward_symbolProfileId_fkey" FOREIGN KEY ("symbolProfileId") REFERENCES "SymbolProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EquityAwardVesting" ADD CONSTRAINT "EquityAwardVesting_awardId_fkey" FOREIGN KEY ("awardId") REFERENCES "EquityAward"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EquityAwardAdjustment" ADD CONSTRAINT "EquityAwardAdjustment_awardId_fkey" FOREIGN KEY ("awardId") REFERENCES "EquityAward"("id") ON DELETE CASCADE ON UPDATE CASCADE;
