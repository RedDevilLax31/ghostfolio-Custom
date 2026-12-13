CREATE TABLE "DividendReinvestmentLink" (
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dividendActivityId" TEXT NOT NULL,
    "buyActivityId" TEXT NOT NULL,

    CONSTRAINT "DividendReinvestmentLink_pkey" PRIMARY KEY ("dividendActivityId")
);

CREATE UNIQUE INDEX "DividendReinvestmentLink_buyActivityId_key"
ON "DividendReinvestmentLink"("buyActivityId");

ALTER TABLE "DividendReinvestmentLink"
ADD CONSTRAINT "DividendReinvestmentLink_dividendActivityId_fkey"
FOREIGN KEY ("dividendActivityId") REFERENCES "Order"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DividendReinvestmentLink"
ADD CONSTRAINT "DividendReinvestmentLink_buyActivityId_fkey"
FOREIGN KEY ("buyActivityId") REFERENCES "Order"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "Tag" ("id", "name")
VALUES ('f7f03c1a-0c2d-4c2b-b566-bdc22026b3c5', 'Dividend Reinvestment')
ON CONFLICT ("id") DO NOTHING;
