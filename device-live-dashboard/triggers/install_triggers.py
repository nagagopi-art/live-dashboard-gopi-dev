from neo4j import GraphDatabase
import os

# Neo4j connection details
NEO4J_PASSWORD = os.environ.get("NEO_HOST_PASSWORD", "c3YHobvtZ2")
NEO4J_USER = os.environ.get("NEO_HOST_USER", "neo4j")
NEO4J_URI = os.environ.get("NEO_HOST", "bolt://34.14.172.240:7687")

# List of trigger files to install (in order)
TRIGGER_FILES = [
    "triggers/syncDeviceHierarchyTrigger.cypher",
    "triggers/feederlocationRPMTrigger.cypher",
    "triggers/starterlocationVoltageCurrentTrigger.cypher",
    "triggers/farmDefaultTimezoneTrigger.cypher",
    "triggers/pumpMonDLocationDefaultsTrigger.cypher",
]
def install_trigger(driver, file_path):
    with open(file_path, 'r') as file:
        # Split the file content by semicolon to handle multiple statements
        statements = file.read().strip().split(';')
        with driver.session(database='system') as session:
            for statement in statements:
                if statement.strip():  # Skip empty statements
                    try:
                        result = session.run(statement.strip() + ';')
                        print(f"Executed statement: {statement.strip()[:50]}...")  # Show first 50 chars of statement
                    except Exception as e:
                        print(f"Error executing statement in {file_path}: {str(e)}")
                        print(f"Failed statement: {statement.strip()}")
                        return False
    return True

def main():
    driver = GraphDatabase.driver(NEO4J_URI, auth=(NEO4J_USER, NEO4J_PASSWORD))
    
    try:
        for file_path in TRIGGER_FILES:
            if os.path.exists(file_path):
                print(f"Installing from {file_path}")
                install_trigger(driver, file_path)
            else:
                print(f"Warning: File not found: {file_path}")
    finally:
        driver.close()

if __name__ == "__main__":
    main()