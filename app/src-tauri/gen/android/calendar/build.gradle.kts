/*
    The calendar engine, a pure Kotlin/JVM port of packages/calendar (TypeScript).
    Its tests run the shared example table, packages/calendar/examples, twice:
    in the machine's own zone (`test`) and in America/New_York (`testNewYork`),
    because results must not depend on the device's default zone.

    → Kotlin's version comes from the root buildscript's kotlin-gradle-plugin.
    → org.json is compileOnly: Android ships it, and bundling the jar into an APK
      trips lint's DuplicatePlatformClasses.
*/
import org.gradle.api.tasks.testing.logging.TestExceptionFormat
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    kotlin("jvm")
}

java {
    sourceCompatibility = JavaVersion.VERSION_1_8
    targetCompatibility = JavaVersion.VERSION_1_8
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_1_8)
    }
}

val orgJson = "org.json:json:20250517"

dependencies {
    compileOnly(orgJson)
    testImplementation(orgJson)
    testImplementation(kotlin("test-junit"))
}

val examplesDir: File = rootProject.projectDir.resolve("../../../../packages/calendar/examples").canonicalFile

tasks.withType<Test>().configureEach {
    useJUnit()
    inputs.dir(examplesDir).withPropertyName("examples").withPathSensitivity(PathSensitivity.RELATIVE)
    systemProperty("calendar.examples", examplesDir.path)
    testLogging {
        events("failed")
        exceptionFormat = TestExceptionFormat.FULL
    }
}

val testNewYork = tasks.register<Test>("testNewYork") {
    description = "Runs the example table with the JVM's default zone set to America/New_York."
    group = "verification"
    testClassesDirs = sourceSets.test.get().output.classesDirs
    classpath = sourceSets.test.get().runtimeClasspath
    systemProperty("user.timezone", "America/New_York")
    // Read by DefaultZoneTest, which fails when the JVM did not take the zone.
    systemProperty("calendar.expectDefaultZone", "America/New_York")
}

tasks.test {
    dependsOn(testNewYork)
}
