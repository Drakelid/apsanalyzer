# APS Analyzer

A read-only web app that analyses glucose, insulin, carb and loop data from AndroidAPS (AAPS), and explains repeating patterns in plain language. It runs in the phone's browser and can be added to the home screen, with no APK or app store.

**Status:** specification stage. There is no app to use yet.

## What it will do

- Let you connect your own data sources in the app, starting with Nightscout and file import.
- Analyse the data in the browser, without sending it to a server run by this project.
- Show standard reports such as time in range and the ambulatory glucose profile.
- Point out patterns, with the days and events behind each one.
- Compare periods, such as before and after a profile change.
- Support pregnancy targets and slow food absorption.

See [SPEC.md](SPEC.md) for the full specification.

## Safety

This is not a medical device and must not be used for treatment decisions. It does not control a pump, calculate doses or recommend setting values. Discuss any change to your treatment with your care team.

## Contributing data

Never commit real health data, Nightscout addresses or access tokens. Test data must be synthetic.
