param([Parameter(Mandatory)][string]$ServerRoot)

# The CI gate can pin a server revision from before the Kratos layout migration.
foreach ($command in @('./cmd/server', './cmd/ones')) {
    if (Test-Path -LiteralPath (Join-Path $ServerRoot "$command/main.go") -PathType Leaf) {
        return $command
    }
}
throw "Cannot locate the Go server command under $ServerRoot/cmd"
