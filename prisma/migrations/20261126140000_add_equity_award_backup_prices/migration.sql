CREATE TABLE "EquityAwardBackupPrice" (
    "id" TEXT NOT NULL,
    "awardId" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "marketPrice" DOUBLE PRECISION NOT NULL,
    "isCarriedForward" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "EquityAwardBackupPrice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EquityAwardBackupPrice_awardId_date_key" ON "EquityAwardBackupPrice"("awardId", "date");
ALTER TABLE "EquityAwardBackupPrice" ADD CONSTRAINT "EquityAwardBackupPrice_awardId_fkey" FOREIGN KEY ("awardId") REFERENCES "EquityAward"("id") ON DELETE CASCADE ON UPDATE CASCADE;
