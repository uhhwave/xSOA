// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "xsoa",
    platforms: [
        .macOS(.v12)
    ],
    products: [
        .executable(name: "xsoa", targets: ["xsoa"]),
        .executable(name: "xsoa-manifest", targets: ["xsoa-manifest"]),
        .library(name: "XSOACore", targets: ["XSOACore"]),
    ],
    targets: [
        .target(
            name: "XSOACore",
            resources: [
                .copy("Resources/xsoa-runtime.js")
            ]
        ),
        .executableTarget(
            name: "xsoa",
            dependencies: ["XSOACore"]
        ),
        .executableTarget(
            name: "xsoa-manifest",
            dependencies: ["XSOACore"]
        ),
        .testTarget(
            name: "XSOACoreTests",
            dependencies: ["XSOACore"]
        ),
    ]
)
