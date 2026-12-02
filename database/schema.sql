/* ============================================================
   Sentinel QA - Microsoft SQL Server schema
   Run:  sqlcmd -S .\SQLEXPRESS -E -C -i database\schema.sql
   Safe to re-run: drops and recreates views/procs, creates
   tables only if they do not exist.
   ============================================================ */
IF DB_ID(N'SentinelQA') IS NULL
    CREATE DATABASE SentinelQA;
GO
USE SentinelQA;
GO

/* ---------- Tables ---------- */

IF OBJECT_ID(N'dbo.TestRuns', N'U') IS NULL
CREATE TABLE dbo.TestRuns (
    RunId        INT IDENTITY(1,1) PRIMARY KEY,
    StartedAt    DATETIME2(0)  NOT NULL DEFAULT SYSUTCDATETIME(),
    FinishedAt   DATETIME2(0)  NULL,
    Status       NVARCHAR(20)  NOT NULL DEFAULT N'running'
                 CONSTRAINT CK_TestRuns_Status CHECK (Status IN (N'running', N'passed', N'failed')),
    TriggeredBy  NVARCHAR(30)  NOT NULL DEFAULT N'cli',
    Browser      NVARCHAR(30)  NOT NULL DEFAULT N'chrome',
    AppVariant   NVARCHAR(20)  NOT NULL DEFAULT N'v1',
    TotalTests   INT NOT NULL DEFAULT 0,
    Passed       INT NOT NULL DEFAULT 0,
    Failed       INT NOT NULL DEFAULT 0,
    Healed       INT NOT NULL DEFAULT 0
);
GO

IF OBJECT_ID(N'dbo.TestResults', N'U') IS NULL
CREATE TABLE dbo.TestResults (
    ResultId       INT IDENTITY(1,1) PRIMARY KEY,
    RunId          INT NOT NULL CONSTRAINT FK_TestResults_Run REFERENCES dbo.TestRuns(RunId) ON DELETE CASCADE,
    TestName       NVARCHAR(200) NOT NULL,
    Status         NVARCHAR(20)  NOT NULL
                   CONSTRAINT CK_TestResults_Status CHECK (Status IN (N'passed', N'failed', N'healed')),
    DurationMs     INT NOT NULL DEFAULT 0,
    Attempts       INT NOT NULL DEFAULT 1,
    ErrorType      NVARCHAR(200) NULL,
    ErrorMessage   NVARCHAR(MAX) NULL,
    RootCause      NVARCHAR(400) NULL,
    ScreenshotFile NVARCHAR(400) NULL,
    ConsoleErrors  NVARCHAR(MAX) NULL,
    CreatedAt      DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME()
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_TestResults_TestName_Run')
    CREATE INDEX IX_TestResults_TestName_Run ON dbo.TestResults (TestName, RunId) INCLUDE (Status, DurationMs);
GO

/* What a locator looked like the last time it worked: used to self-heal. */
IF OBJECT_ID(N'dbo.ElementFingerprints', N'U') IS NULL
CREATE TABLE dbo.ElementFingerprints (
    LocatorKey   NVARCHAR(200) NOT NULL PRIMARY KEY,
    Strategy     NVARCHAR(30)  NOT NULL,
    Locator      NVARCHAR(400) NOT NULL,
    Fingerprint  NVARCHAR(MAX) NOT NULL CONSTRAINT CK_Fingerprint_Json CHECK (ISJSON(Fingerprint) = 1),
    UpdatedAt    DATETIME2(0)  NOT NULL DEFAULT SYSUTCDATETIME()
);
GO

IF OBJECT_ID(N'dbo.HealingEvents', N'U') IS NULL
CREATE TABLE dbo.HealingEvents (
    HealingId    INT IDENTITY(1,1) PRIMARY KEY,
    RunId        INT NOT NULL CONSTRAINT FK_Healing_Run REFERENCES dbo.TestRuns(RunId) ON DELETE CASCADE,
    TestName     NVARCHAR(200) NOT NULL,
    LocatorKey   NVARCHAR(200) NOT NULL,
    OldLocator   NVARCHAR(400) NOT NULL,
    NewLocator   NVARCHAR(400) NOT NULL,
    Confidence   DECIMAL(5,2)  NOT NULL,
    CreatedAt    DATETIME2(0)  NOT NULL DEFAULT SYSUTCDATETIME()
);
GO

/* UI Lab: the element renames a user designed in the browser (single row). */
IF OBJECT_ID(N'dbo.LabSettings', N'U') IS NULL
CREATE TABLE dbo.LabSettings (
    Id         INT NOT NULL PRIMARY KEY CONSTRAINT CK_LabSettings_Single CHECK (Id = 1),
    Renames    NVARCHAR(MAX) NOT NULL CONSTRAINT CK_LabSettings_Json CHECK (ISJSON(Renames) = 1),
    UpdatedAt  DATETIME2(0) NOT NULL DEFAULT SYSUTCDATETIME()
);
GO

/* ---------- Views ---------- */

/* Flakiness: how often a test flips between pass and fail across consecutive runs.
   Uses LAG() over each test's history; healed counts as passing. */
CREATE OR ALTER VIEW dbo.vw_TestFlakiness AS
WITH History AS (
    SELECT  r.TestName,
            r.RunId,
            r.DurationMs,
            CASE WHEN r.Status = N'failed' THEN 0 ELSE 1 END AS IsPass,
            LAG(CASE WHEN r.Status = N'failed' THEN 0 ELSE 1 END)
                OVER (PARTITION BY r.TestName ORDER BY r.RunId) AS PrevIsPass
    FROM dbo.TestResults r
)
SELECT  TestName,
        COUNT(*)                                             AS Executions,
        SUM(IsPass)                                          AS Passes,
        COUNT(*) - SUM(IsPass)                               AS Failures,
        SUM(CASE WHEN PrevIsPass IS NOT NULL AND PrevIsPass <> IsPass THEN 1 ELSE 0 END) AS Flips,
        CAST(100.0 * SUM(IsPass) / COUNT(*) AS DECIMAL(5,1)) AS PassRatePct,
        CAST(CASE WHEN COUNT(*) < 2 THEN 0
                  ELSE 100.0 * SUM(CASE WHEN PrevIsPass IS NOT NULL AND PrevIsPass <> IsPass THEN 1 ELSE 0 END)
                       / (COUNT(*) - 1) END AS DECIMAL(5,1)) AS FlakinessPct,
        AVG(DurationMs)                                      AS AvgDurationMs
FROM History
GROUP BY TestName;
GO

CREATE OR ALTER VIEW dbo.vw_DailyTrend AS
SELECT  CAST(StartedAt AS DATE) AS RunDate,
        COUNT(*)                AS Runs,
        SUM(Passed)             AS Passed,
        SUM(Failed)             AS Failed,
        SUM(Healed)             AS Healed
FROM dbo.TestRuns
WHERE Status <> N'running'
GROUP BY CAST(StartedAt AS DATE);
GO

/* ---------- Stored procedures ---------- */

CREATE OR ALTER PROCEDURE dbo.usp_FinishRun @RunId INT
AS
BEGIN
    SET NOCOUNT ON;
    UPDATE t
    SET    FinishedAt = SYSUTCDATETIME(),
           TotalTests = s.Total,
           Passed     = s.Passed,
           Failed     = s.Failed,
           Healed     = s.Healed,
           Status     = CASE WHEN s.Failed > 0 THEN N'failed' ELSE N'passed' END
    FROM dbo.TestRuns t
    CROSS APPLY (
        SELECT COUNT(*)                                              AS Total,
               SUM(CASE WHEN Status = N'passed' THEN 1 ELSE 0 END)  AS Passed,
               SUM(CASE WHEN Status = N'failed' THEN 1 ELSE 0 END)  AS Failed,
               SUM(CASE WHEN Status = N'healed' THEN 1 ELSE 0 END)  AS Healed
        FROM dbo.TestResults WHERE RunId = t.RunId
    ) s
    WHERE t.RunId = @RunId;

    SELECT * FROM dbo.TestRuns WHERE RunId = @RunId;
END;
GO

CREATE OR ALTER PROCEDURE dbo.usp_UpsertFingerprint
    @LocatorKey NVARCHAR(200), @Strategy NVARCHAR(30), @Locator NVARCHAR(400), @Fingerprint NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    MERGE dbo.ElementFingerprints AS target
    USING (SELECT @LocatorKey AS LocatorKey) AS src ON target.LocatorKey = src.LocatorKey
    WHEN MATCHED THEN
        UPDATE SET Strategy = @Strategy, Locator = @Locator, Fingerprint = @Fingerprint, UpdatedAt = SYSUTCDATETIME()
    WHEN NOT MATCHED THEN
        INSERT (LocatorKey, Strategy, Locator, Fingerprint) VALUES (@LocatorKey, @Strategy, @Locator, @Fingerprint);
END;
GO

PRINT N'SentinelQA schema ready.';
GO
